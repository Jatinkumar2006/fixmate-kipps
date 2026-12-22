/**
 * FixMate Registration, Roster Matching, Guardian Check, CSV Import & Admin Approval Service.
 *
 * Dependencies (`db`, `kipps`, `cfg`) are injectable so unit tests run cleanly without
 * needing a live MySQL instance or Kipps API key.
 */

const { config } = require('../config');
const defaultDb = require('../db');
const defaultKipps = require('./kipps');
const { writeAuditLog } = require('./audit');
const { insertCallLog } = require('../utils/callLogs');
const { normalizePhone, hashGuardianPhone, maskPhone } = require('../utils/phone');
const { deriveZone, CATEGORIES, REGISTRATION_STATUSES } = require('../utils/rules');
const { parseCsv, safeText, normalizeEmail } = require('../utils/csv');
const { AppError } = require('../middleware/errors');

function createRegistrationService({ db = defaultDb, kipps = defaultKipps, cfg = config } = {}) {
  async function getProperty(propertyId) {
    const rows = await db.query(
      'SELECT id, name, type, admin_label, admin_phone FROM properties WHERE id = ? LIMIT 1',
      [propertyId]
    );
    return rows[0] || null;
  }

  async function lookupRoster(propertyId, identifier) {
    const cleanId = safeText(identifier, 64).toUpperCase();
    if (!cleanId) return null;
    const rows = await db.query(
      `SELECT id, property_id, identifier, name, email, block_or_building, room_or_flat, zone, department_or_year
       FROM roster
       WHERE property_id = ? AND UPPER(identifier) = ?
       LIMIT 1`,
      [propertyId, cleanId]
    );
    return rows[0] || null;
  }

  async function isGuardianPhone(propertyId, normalizedPhone) {
    const phoneHash = hashGuardianPhone(normalizedPhone, cfg.security.guardianHashSalt);
    if (!phoneHash) return false;
    const rows = await db.query(
      'SELECT id FROM guardian_phone_hashes WHERE property_id = ? AND phone_hash = ? LIMIT 1',
      [propertyId, phoneHash]
    );
    return rows.length > 0;
  }

  async function registerResident(payload) {
    const propertyId = Number(payload.property_id);
    if (!Number.isInteger(propertyId) || propertyId <= 0) {
      throw new AppError(400, 'Please select a valid property.', 'INVALID_PROPERTY');
    }

    const property = await getProperty(propertyId);
    if (!property) {
      throw new AppError(404, 'Selected property not found.', 'PROPERTY_NOT_FOUND');
    }

    const phone = normalizePhone(payload.phone);
    if (!phone) {
      throw new AppError(400, 'Please enter a valid mobile number (e.g. 9829012345 or +919829012345).', 'INVALID_PHONE');
    }

    const identifier = safeText(payload.identifier, 64).toUpperCase();
    if (!identifier) {
      throw new AppError(400, 'Identifier (roll number / flat number / employee ID) is required.', 'MISSING_IDENTIFIER');
    }

    // Check duplicate phone
    const existing = await db.query(
      'SELECT id, status FROM residents WHERE phone = ? LIMIT 1',
      [phone]
    );
    if (existing.length > 0) {
      throw new AppError(409, 'This mobile number is already registered in FixMate.', 'DUPLICATE_PHONE');
    }

    // Block known guardian / parent numbers (hash-only check)
    const guardianBlocked = await isGuardianPhone(propertyId, phone);
    if (guardianBlocked) {
      throw new AppError(
        400,
        "This looks like a guardian's number. Please enter your own number.",
        'GUARDIAN_NUMBER_BLOCKED'
      );
    }

    // Match against official roster
    const rosterEntry = await lookupRoster(propertyId, identifier);
    const rosterMatch = Boolean(rosterEntry);

    const name = rosterMatch && rosterEntry.name
      ? rosterEntry.name
      : safeText(payload.name, 120);
    const block = rosterMatch && rosterEntry.block_or_building
      ? rosterEntry.block_or_building
      : safeText(payload.block_or_building, 80);
    const room = rosterMatch && rosterEntry.room_or_flat
      ? rosterEntry.room_or_flat
      : safeText(payload.room_or_flat, 40);
    const zone = rosterMatch && rosterEntry.zone
      ? rosterEntry.zone
      : (safeText(payload.zone, 80) || deriveZone(block, room));

    const rawEmail = payload.email !== undefined && payload.email !== null && String(payload.email).trim() !== ''
      ? String(payload.email).trim()
      : (rosterMatch && rosterEntry.email ? rosterEntry.email : '');
    let email = null;
    if (rawEmail) {
      email = normalizeEmail(rawEmail);
      if (!email) {
        throw new AppError(400, 'Please enter a valid email address.', 'INVALID_EMAIL');
      }
    }

    if (!name) throw new AppError(400, 'Full name is required.', 'MISSING_NAME');
    if (!block) throw new AppError(400, 'Block / building / floor is required.', 'MISSING_BLOCK');
    if (!room) throw new AppError(400, 'Room / flat / desk number is required.', 'MISSING_ROOM');

    const result = await db.query(
      `INSERT INTO residents
        (property_id, name, phone, email, identifier, block_or_building, room_or_flat, zone, status, roster_match)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [propertyId, name, phone, email, identifier, block, room, zone, rosterMatch ? 1 : 0]
    );

    const adminLabel = property.admin_label || 'Chief Warden';
    return {
      id: result.insertId,
      property_id: propertyId,
      property_name: property.name,
      name,
      phone,
      email,
      identifier,
      block_or_building: block,
      room_or_flat: room,
      zone,
      status: 'pending',
      roster_match: rosterMatch,
      message: `Request sent. You will get access once the ${adminLabel} approves.`,
    };
  }

  async function importRosterCsv(propertyId, csvText, actorId = null) {
    const propId = Number(propertyId);
    const property = await getProperty(propId);
    if (!property) throw new AppError(404, 'Property not found', 'PROPERTY_NOT_FOUND');

    if (typeof csvText !== 'string' || !csvText.trim()) {
      throw new AppError(400, 'CSV content is empty', 'EMPTY_CSV');
    }
    if (Buffer.byteLength(csvText, 'utf8') > cfg.security.csvMaxBytes) {
      throw new AppError(413, 'CSV file exceeds 2 MB limit', 'CSV_TOO_LARGE');
    }

    let parsed;
    try {
      parsed = parseCsv(csvText, { maxRows: cfg.security.csvMaxRows });
    } catch (err) {
      throw new AppError(400, err.message, 'INVALID_CSV');
    }

    const required = ['identifier', 'name', 'block_or_building', 'room_or_flat'];
    const missing = required.filter((col) => !parsed.headers.includes(col));
    if (missing.length > 0) {
      throw new AppError(400, `Missing required CSV columns: ${missing.join(', ')}`, 'MISSING_COLUMNS');
    }

    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let guardianHashesStored = 0;
    const errors = [];

    for (let idx = 0; idx < parsed.rows.length; idx++) {
      const row = parsed.rows[idx];
      const rowNum = idx + 2; // 1-indexed including header

      const identifier = safeText(row.identifier, 64).toUpperCase();
      const name = safeText(row.name, 120);
      const email = row.email ? normalizeEmail(row.email) : null;
      const block = safeText(row.block_or_building, 80);
      const room = safeText(row.room_or_flat, 40);
      const zone = safeText(row.zone, 80) || deriveZone(block, room);
      const dept = safeText(row.department_or_year, 80) || null;

      if (!identifier || !name || !block || !room) {
        skipped++;
        errors.push({ row: rowNum, reason: 'Missing required field (identifier, name, block, or room)' });
        continue;
      }

      // Hash & store guardian phone separately, NEVER in roster table
      if (row.guardian_phone) {
        const gHash = hashGuardianPhone(row.guardian_phone, cfg.security.guardianHashSalt);
        if (gHash) {
          await db.query(
            'INSERT IGNORE INTO guardian_phone_hashes (property_id, phone_hash) VALUES (?, ?)',
            [propId, gHash]
          );
          guardianHashesStored++;
        }
      }

      // Note: any `reference_phone` or unmapped phone column is intentionally ignored and never stored in `roster`
      const existing = await db.query(
        'SELECT id FROM roster WHERE property_id = ? AND identifier = ? LIMIT 1',
        [propId, identifier]
      );
      if (existing.length > 0) {
        await db.query(
          `UPDATE roster
           SET name = ?, email = ?, block_or_building = ?, room_or_flat = ?, zone = ?, department_or_year = ?
           WHERE id = ?`,
          [name, email, block, room, zone, dept, existing[0].id]
        );
        updated++;
      } else {
        await db.query(
          `INSERT INTO roster
            (property_id, identifier, name, email, block_or_building, room_or_flat, zone, department_or_year)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [propId, identifier, name, email, block, room, zone, dept]
        );
        inserted++;
      }
    }

    await writeAuditLog(db, {
      actorId,
      action: 'roster.import',
      target: `property:${propId} inserted:${inserted} updated:${updated} guardian_hashes:${guardianHashesStored}`,
    });

    return {
      property_id: propId,
      total_rows: parsed.rows.length,
      inserted,
      updated,
      skipped,
      guardian_columns_dropped: parsed.droppedColumns,
      guardian_hashes_stored: guardianHashesStored,
      errors: errors.slice(0, 25),
    };
  }

  async function getResidentWithProperty(residentId) {
    const rows = await db.query(
      `SELECT r.*, p.name AS property_name, p.type AS property_type, p.admin_label
       FROM residents r
       JOIN properties p ON p.id = r.property_id
       WHERE r.id = ?
       LIMIT 1`,
      [residentId]
    );
    return rows[0] || null;
  }

  /**
   * Approve a resident (optionally editing details first).
   * SAVE automation: upserts Kipps Contact with stage='Registered' (single_select)
   * + mirrored tag `stage:registered` + `approved-resident`.
   * Optionally logs/triggers confirmation voice call (honoring MOCK_CALLS=true).
   */
  async function approveResident(residentId, { actorId = null, updates = null, sendConfirmation = false } = {}) {
    const resident = await getResidentWithProperty(residentId);
    if (!resident) throw new AppError(404, 'Resident not found', 'RESIDENT_NOT_FOUND');

    const name = updates?.name ? safeText(updates.name, 120) : resident.name;
    let email = resident.email || null;
    if (updates && Object.prototype.hasOwnProperty.call(updates, 'email')) {
      const raw = updates.email ? String(updates.email).trim() : '';
      if (raw) {
        const norm = normalizeEmail(raw);
        if (!norm) throw new AppError(400, 'Please enter a valid email address.', 'INVALID_EMAIL');
        email = norm;
      } else {
        email = null;
      }
    }
    const block = updates?.block_or_building ? safeText(updates.block_or_building, 80) : resident.block_or_building;
    const room = updates?.room_or_flat ? safeText(updates.room_or_flat, 40) : resident.room_or_flat;
    const identifier = updates?.identifier ? safeText(updates.identifier, 64).toUpperCase() : resident.identifier;
    const zone = updates?.zone
      ? safeText(updates.zone, 80)
      : (updates?.block_or_building || updates?.room_or_flat ? deriveZone(block, room) : resident.zone);

    // 1. Update resident status in MySQL first (source of truth)
    await db.query(
      `UPDATE residents
       SET name = ?, email = ?, identifier = ?, block_or_building = ?, room_or_flat = ?, zone = ?,
           status = 'approved', rejection_reason = NULL, approved_by = ?, approved_at = NOW()
       WHERE id = ?`,
      [name, email, identifier, block, room, zone, actorId, resident.id]
    );

    // 2. SAVE automation: upsert Kipps Contact with custom fields + tags + stage + optional email
    const syncResult = await kipps.upsertContact({
      phone: resident.phone,
      name,
      email,
      existingContactId: resident.kipps_contact_id,
      stage: 'Registered',
      addTags: ['approved-resident'],
      removeTags: ['rejected', 'blocked'],
      customFields: {
        role: 'resident',
        property: resident.property_name,
        block,
        room,
        zone,
        identifier,
      },
      source: 'MANUAL',
    });

    const syncStatus = syncResult.ok
      ? 'synced'
      : (syncResult.skipped ? 'skipped_no_key' : (syncResult.error || 'sync_failed'));
    const nextContactId = syncResult.contactId || resident.kipps_contact_id || null;

    await db.query(
      'UPDATE residents SET kipps_contact_id = ?, kipps_sync_status = ? WHERE id = ?',
      [nextContactId, syncStatus, resident.id]
    );

    // 3. Optional confirmation call (MOCK_CALLS=true logs to call_logs instead of dialing)
    let confirmationCall = null;
    if (sendConfirmation && typeof kipps.triggerOutboundCall === 'function') {
      const msg = 'FixMate active ho gaya. Kisi bhi problem ke liye is number pe call kijiye.';
      confirmationCall = await kipps.triggerOutboundCall({
        phone: resident.phone,
        name,
        message: msg,
        context: { event: 'resident_approved', resident_id: resident.id },
      });
      await insertCallLog(db, {
        ticketId: null,
        phone: resident.phone,
        direction: 'outbound',
        callId: confirmationCall.callId,
        outcome: confirmationCall.outcome,
        purpose: 'registration_confirmation',
        recipientRole: 'resident',
        recipientName: name,
        recipientId: resident.id,
        residentId: resident.id,
        messageText: msg,
        location: `${block}, Room ${room}`,
        trigger: 'admin',
      });
    }

    await writeAuditLog(db, {
      actorId,
      action: 'resident.approve',
      target: `resident:${resident.id} phone:${maskPhone(resident.phone)} kipps:${syncStatus}`,
    });

    return {
      id: resident.id,
      status: 'approved',
      name,
      email,
      identifier,
      block_or_building: block,
      room_or_flat: room,
      zone,
      kipps_contact_id: nextContactId,
      kipps_sync_status: syncStatus,
      confirmation_call: confirmationCall,
    };
  }

  async function rejectResident(residentId, { actorId = null, reason = '' } = {}) {
    const resident = await getResidentWithProperty(residentId);
    if (!resident) throw new AppError(404, 'Resident not found', 'RESIDENT_NOT_FOUND');

    const cleanReason = safeText(reason, 255) || 'Rejected by administrator';
    await db.query(
      `UPDATE residents
       SET status = 'rejected', rejection_reason = ?, approved_by = ?, approved_at = NULL
       WHERE id = ?`,
      [cleanReason, actorId, resident.id]
    );

    const syncResult = await kipps.upsertContact({
      phone: resident.phone,
      name: resident.name,
      existingContactId: resident.kipps_contact_id,
      addTags: ['rejected'],
      removeTags: ['approved-resident', 'blocked'],
      customFields: { role: 'resident', property: resident.property_name, status: 'rejected' },
      source: 'MANUAL',
    });

    const syncStatus = syncResult.ok
      ? 'synced'
      : (syncResult.skipped ? 'skipped_no_key' : (syncResult.error || 'sync_failed'));
    await db.query(
      'UPDATE residents SET kipps_contact_id = ?, kipps_sync_status = ? WHERE id = ?',
      [syncResult.contactId || resident.kipps_contact_id || null, syncStatus, resident.id]
    );

    await writeAuditLog(db, {
      actorId,
      action: 'resident.reject',
      target: `resident:${resident.id} reason:${cleanReason.slice(0, 80)}`,
    });

    return { id: resident.id, status: 'rejected', rejection_reason: cleanReason, kipps_sync_status: syncStatus };
  }

  async function blockResident(residentId, { actorId = null, reason = '' } = {}) {
    const resident = await getResidentWithProperty(residentId);
    if (!resident) throw new AppError(404, 'Resident not found', 'RESIDENT_NOT_FOUND');

    const cleanReason = safeText(reason, 255) || 'Blocked by administrator';
    await db.query(
      `UPDATE residents
       SET status = 'blocked', rejection_reason = ?, approved_by = ?
       WHERE id = ?`,
      [cleanReason, actorId, resident.id]
    );

    const syncResult = await kipps.upsertContact({
      phone: resident.phone,
      name: resident.name,
      existingContactId: resident.kipps_contact_id,
      addTags: ['blocked'],
      removeTags: ['approved-resident', 'rejected'],
      customFields: { role: 'resident', property: resident.property_name, status: 'blocked' },
      source: 'MANUAL',
    });

    const syncStatus = syncResult.ok
      ? 'synced'
      : (syncResult.skipped ? 'skipped_no_key' : (syncResult.error || 'sync_failed'));
    await db.query(
      'UPDATE residents SET kipps_contact_id = ?, kipps_sync_status = ? WHERE id = ?',
      [syncResult.contactId || resident.kipps_contact_id || null, syncStatus, resident.id]
    );

    await writeAuditLog(db, {
      actorId,
      action: 'resident.block',
      target: `resident:${resident.id} reason:${cleanReason.slice(0, 80)}`,
    });

    return { id: resident.id, status: 'blocked', rejection_reason: cleanReason, kipps_sync_status: syncStatus };
  }

  async function bulkApproveRosterMatched({ propertyId = null, actorId = null } = {}) {
    const params = [];
    let sql = `SELECT id FROM residents WHERE status = 'pending' AND roster_match = 1`;
    if (propertyId) {
      sql += ' AND property_id = ?';
      params.push(Number(propertyId));
    }
    const rows = await db.query(sql, params);
    const results = [];
    for (const row of rows) {
      const res = await approveResident(row.id, { actorId });
      results.push(res);
    }
    return { approved_count: results.length, results };
  }

  async function listResidents({ propertyId = null, status = null, rosterMatch = null, block = null, search = null } = {}) {
    const where = ['1=1'];
    const params = [];
    if (propertyId) { where.push('r.property_id = ?'); params.push(Number(propertyId)); }
    if (status && REGISTRATION_STATUSES.includes(status)) { where.push('r.status = ?'); params.push(status); }
    if (rosterMatch === 'true' || rosterMatch === '1') { where.push('r.roster_match = 1'); }
    if (rosterMatch === 'false' || rosterMatch === '0') { where.push('r.roster_match = 0'); }
    if (block) { where.push('r.block_or_building = ?'); params.push(safeText(block, 80)); }
    if (search) {
      const like = `%${safeText(search, 80)}%`;
      where.push('(r.name LIKE ? OR r.phone LIKE ? OR r.identifier LIKE ? OR r.room_or_flat LIKE ?)');
      params.push(like, like, like, like);
    }

    return db.query(
      `SELECT r.id, r.property_id, p.name AS property_name, p.type AS property_type,
              r.name, r.phone, r.email, r.identifier, r.block_or_building, r.room_or_flat, r.zone,
              r.status, r.roster_match, r.rejection_reason, r.approved_at,
              r.kipps_contact_id, r.kipps_sync_status, r.created_at
       FROM residents r
       JOIN properties p ON p.id = r.property_id
       WHERE ${where.join(' AND ')}
       ORDER BY FIELD(r.status, 'pending', 'approved', 'rejected', 'blocked'), r.created_at DESC
       LIMIT 500`,
      params
    );
  }

  function validateStaffPayload(payload) {
    const name = safeText(payload.name, 120);
    const phone = normalizePhone(payload.phone);
    const category = String(payload.category || '').trim().toLowerCase();
    const propertyId = Number(payload.property_id || 1);
    if (!name) throw new AppError(400, 'Technician name is required');
    if (!phone) throw new AppError(400, 'Valid technician phone number is required');
    if (!CATEGORIES.includes(category)) throw new AppError(400, `Category must be one of: ${CATEGORIES.join(', ')}`);
    if (!Number.isInteger(propertyId) || propertyId <= 0) throw new AppError(400, 'Invalid property_id');
    return { name, phone, category, propertyId, active: payload.active === false || payload.active === 0 ? 0 : 1 };
  }

  return {
    getProperty,
    lookupRoster,
    isGuardianPhone,
    registerResident,
    importRosterCsv,
    approveResident,
    rejectResident,
    blockResident,
    bulkApproveRosterMatched,
    listResidents,
    validateStaffPayload,
  };
}

module.exports = { createRegistrationService, ...createRegistrationService() };
