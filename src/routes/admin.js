const express = require('express');
const db = require('../db');
const regService = require('../services/registration');
const { requireAdmin } = require('../middleware/auth');
const { writeAuditLog } = require('../services/audit');
const { normalizePhone } = require('../utils/phone');
const { safeText } = require('../utils/csv');
const { AppError } = require('../middleware/errors');
const { CATEGORIES, PRIORITIES, TICKET_STATUSES, TICKET_STATUS_TO_STAGE, stageToTag, getTimers } = require('../utils/rules');
const { config } = require('../config');
const {
  CALL_PURPOSES,
  RECIPIENT_ROLES,
  PURPOSE_LABELS,
  humanizeOutcome,
  formatCallLogRow,
  formatAuditEntry,
  parseAuditTarget,
  toCsv,
} = require('../utils/callLogs');
const { getOutboundStatusSummary } = require('../services/outboundGuard');
const { getChannel } = require('../services/channels');
const { formatIstSlot } = require('../utils/rules');
const { resetDemoTickets } = require('../services/demoReset');
const kippsSync = require('../services/kippsSync');
const scheduler = require('../services/scheduler');

const router = express.Router();

// All routes below require authenticated admin (Chief Warden / Society Manager / Facility Manager)
router.use(requireAdmin);

function isShowPhones(val) {
  return val === 'true' || val === '1' || val === true;
}

function parseDateParam(val, endOfDay = false) {
  const s = String(val || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return endOfDay ? `${s} 23:59:59` : `${s} 00:00:00`;
}

async function queryCallLogs(query = {}, defaultLimit = 200) {
  const where = ['1=1'];
  const params = [];

  if (query.ticket_id !== undefined && String(query.ticket_id).trim() !== '') {
    const tid = Number(query.ticket_id);
    if (Number.isInteger(tid) && tid > 0) {
      where.push('cl.ticket_id = ?');
      params.push(tid);
    }
  }
  if (query.purpose && CALL_PURPOSES.includes(String(query.purpose).trim())) {
    where.push('cl.purpose = ?');
    params.push(String(query.purpose).trim());
  }
  if (query.role && RECIPIENT_ROLES.includes(String(query.role).trim())) {
    where.push('cl.recipient_role = ?');
    params.push(String(query.role).trim());
  }
  if (query.outcome && String(query.outcome).trim()) {
    const oc = safeText(query.outcome, 40).toLowerCase();
    where.push('(LOWER(cl.outcome) = ? OR LOWER(cl.outcome) = ?)');
    params.push(oc, `wa:${oc}`);
  }
  const fromDt = parseDateParam(query.from, false);
  if (fromDt) {
    where.push('cl.created_at >= ?');
    params.push(fromDt);
  }
  const toDt = parseDateParam(query.to, true);
  if (toDt) {
    where.push('cl.created_at <= ?');
    params.push(toDt);
  }
  if (query.search && String(query.search).trim()) {
    const like = `%${safeText(query.search, 80)}%`;
    where.push(
      '(cl.message_text LIKE ? OR cl.complaint_snapshot LIKE ? OR cl.recipient_name LIKE ? OR cl.location LIKE ? OR cl.category LIKE ? OR cl.kipps_call_id LIKE ? OR r.name LIKE ?)'
    );
    params.push(like, like, like, like, like, like, like);
  }

  const limit = Math.min(Math.max(Number(query.limit) || defaultLimit, 1), 1000);
  const showFullPhone = isShowPhones(query.show_phones);

  const rows = await db.query(
    `SELECT cl.id, cl.ticket_id, cl.phone, cl.direction, cl.kipps_call_id, cl.outcome,
            cl.purpose, cl.recipient_role, cl.recipient_name, cl.recipient_id,
            cl.resident_id, cl.message_text, cl.category, cl.location,
            cl.complaint_snapshot, cl.\`trigger\`, cl.attempt_no, cl.call_status, cl.deferred_until, cl.created_at,
            COALESCE(r.name, rt.name) AS resident_name
     FROM call_logs cl
     LEFT JOIN residents r ON r.id = cl.resident_id
     LEFT JOIN tickets t ON t.id = cl.ticket_id
     LEFT JOIN residents rt ON rt.id = t.resident_id
     WHERE ${where.join(' AND ')}
     ORDER BY cl.created_at DESC, cl.id DESC
     LIMIT ?`,
    [...params, limit]
  );

  return {
    showFullPhone,
    rows: rows.map((row) => formatCallLogRow(row, { showFullPhone })),
  };
}

async function queryAuditLogs(query = {}, defaultLimit = 200) {
  const where = ['1=1'];
  const params = [];

  const fromDt = parseDateParam(query.from, false);
  if (fromDt) {
    where.push('a.created_at >= ?');
    params.push(fromDt);
  }
  const toDt = parseDateParam(query.to, true);
  if (toDt) {
    where.push('a.created_at <= ?');
    params.push(toDt);
  }
  if (query.search && String(query.search).trim()) {
    const like = `%${safeText(query.search, 80)}%`;
    where.push('(a.action LIKE ? OR a.target LIKE ? OR u.name LIKE ?)');
    params.push(like, like, like);
  }

  const limit = Math.min(Math.max(Number(query.limit) || defaultLimit, 1), 1000);
  const rows = await db.query(
    `SELECT a.id, a.actor_id, u.name AS actor_name, u.role AS actor_role,
            p.admin_label AS actor_admin_label, a.action, a.target, a.created_at
     FROM audit_log a
     LEFT JOIN users u ON u.id = a.actor_id
     LEFT JOIN properties p ON p.id = u.property_id
     WHERE ${where.join(' AND ')}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ?`,
    [...params, limit]
  );

  // Batch-resolve resident, staff, and property names for human-readable audit sentences
  const residentIds = new Set();
  const staffIds = new Set();
  const propertyIds = new Set();
  for (const r of rows) {
    const parsed = parseAuditTarget(r.target);
    if (parsed.resident && /^\d+$/.test(parsed.resident)) residentIds.add(Number(parsed.resident));
    if (parsed.staff && /^\d+$/.test(parsed.staff)) staffIds.add(Number(parsed.staff));
    if (parsed.property && /^\d+$/.test(parsed.property)) propertyIds.add(Number(parsed.property));
  }

  const lookupMaps = { residents: new Map(), staff: new Map(), properties: new Map() };
  if (residentIds.size > 0) {
    const ids = [...residentIds];
    const ph = ids.map(() => '?').join(',');
    const resRows = await db.query(`SELECT id, name FROM residents WHERE id IN (${ph})`, ids);
    for (const x of resRows) lookupMaps.residents.set(Number(x.id), x.name);
  }
  if (staffIds.size > 0) {
    const ids = [...staffIds];
    const ph = ids.map(() => '?').join(',');
    const stRows = await db.query(`SELECT id, name FROM staff WHERE id IN (${ph})`, ids);
    for (const x of stRows) lookupMaps.staff.set(Number(x.id), x.name);
  }
  if (propertyIds.size > 0) {
    const ids = [...propertyIds];
    const ph = ids.map(() => '?').join(',');
    const prRows = await db.query(`SELECT id, name FROM properties WHERE id IN (${ph})`, ids);
    for (const x of prRows) lookupMaps.properties.set(Number(x.id), x.name);
  }

  return rows.map((r) => formatAuditEntry(r, lookupMaps));
}

router.get('/summary', async (req, res, next) => {
  try {
    const [pendingRow] = await db.query(
      "SELECT COUNT(*) AS cnt FROM residents WHERE status = 'pending'"
    );
    const [approvedRow] = await db.query(
      "SELECT COUNT(*) AS cnt FROM residents WHERE status = 'approved'"
    );
    const [rosterRow] = await db.query('SELECT COUNT(*) AS cnt FROM roster');
    const [guardianRow] = await db.query('SELECT COUNT(*) AS cnt FROM guardian_phone_hashes');
    const [staffRow] = await db.query('SELECT COUNT(*) AS cnt FROM staff WHERE active = 1');

    return res.json({
      pending_residents: Number(pendingRow?.cnt || 0),
      approved_residents: Number(approvedRow?.cnt || 0),
      roster_count: Number(rosterRow?.cnt || 0),
      guardian_hashes_count: Number(guardianRow?.cnt || 0),
      active_staff_count: Number(staffRow?.cnt || 0),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/residents', async (req, res, next) => {
  try {
    const residents = await regService.listResidents({
      propertyId: req.query.property_id,
      status: req.query.status,
      rosterMatch: req.query.roster_match,
      block: req.query.block,
      search: req.query.search,
    });

    // Enrich each resident with computed Kipps Contact stage & tags from latest ACTIVE ticket
    const ticketRows = await db.query(
      `SELECT id, resident_id, category, priority, status
       FROM tickets
       ORDER BY id DESC`
    );
    const activeSet = new Set(['open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated', 'resolved']);
    const latestActive = new Map();
    const latestClosed = new Map();
    for (const t of ticketRows) {
      if (activeSet.has(t.status) && !latestActive.has(t.resident_id)) {
        latestActive.set(t.resident_id, t);
      } else if (t.status === 'closed' && !latestClosed.has(t.resident_id)) {
        latestClosed.set(t.resident_id, t);
      }
    }

    const enriched = residents.map((r) => {
      const act = latestActive.get(r.id);
      const cls = latestClosed.get(r.id);
      let kippsStage = null;
      const kippsTags = [];

      if (r.status === 'approved') {
        kippsTags.push('approved-resident');
        if (act) {
          kippsStage = TICKET_STATUS_TO_STAGE[act.status] || 'New complaint';
          kippsTags.push(act.category, act.priority, stageToTag(kippsStage));
          if (act.status === 'escalated') kippsTags.push('escalated');
        } else if (cls) {
          kippsStage = 'Closed';
          kippsTags.push(stageToTag(kippsStage));
        } else {
          kippsStage = 'Registered';
          kippsTags.push(stageToTag(kippsStage));
        }
      } else if (r.status === 'rejected' || r.status === 'blocked') {
        kippsTags.push(r.status);
      }

      return {
        ...r,
        kipps_stage: kippsStage,
        kipps_tags: [...new Set(kippsTags.filter(Boolean))],
      };
    });

    return res.json({ residents: enriched });
  } catch (err) {
    return next(err);
  }
});

router.post('/residents/bulk-approve', async (req, res, next) => {
  try {
    const propertyId = req.body?.property_id || null;
    const result = await regService.bulkApproveRosterMatched({
      propertyId,
      actorId: req.user.id,
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/residents/:id/approve', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid resident id');
    const result = await regService.approveResident(id, {
      actorId: req.user.id,
      updates: req.body?.updates || null,
      sendConfirmation: Boolean(req.body?.send_confirmation),
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/residents/:id/reject', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid resident id');
    const result = await regService.rejectResident(id, {
      actorId: req.user.id,
      reason: req.body?.reason || '',
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/residents/:id/block', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid resident id');
    const result = await regService.blockResident(id, {
      actorId: req.user.id,
      reason: req.body?.reason || '',
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// --- Roster CSV import & viewing ---
router.get('/roster', async (req, res, next) => {
  try {
    const propertyId = Number(req.query.property_id || req.user.property_id || 1);
    const rows = await db.query(
      `SELECT id, property_id, identifier, name, email, block_or_building, room_or_flat, zone, department_or_year, created_at
       FROM roster
       WHERE property_id = ?
       ORDER BY identifier ASC
       LIMIT 500`,
      [propertyId]
    );
    return res.json({ roster: rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/roster/import', async (req, res, next) => {
  try {
    const propertyId = Number(req.body?.property_id || req.query.property_id || req.user.property_id || 1);
    const csvText = typeof req.body === 'string' ? req.body : req.body?.csv;
    const summary = await regService.importRosterCsv(propertyId, csvText, req.user.id);
    return res.json(summary);
  } catch (err) {
    return next(err);
  }
});

// --- Technicians (staff) management ---
router.get('/staff', async (req, res, next) => {
  try {
    const rows = await db.query(
      `SELECT id, property_id, name, phone, category, active, kipps_contact_id, created_at
       FROM staff
       ORDER BY category ASC, name ASC`
    );
    return res.json({ staff: rows, categories: CATEGORIES });
  } catch (err) {
    return next(err);
  }
});

router.post('/staff', async (req, res, next) => {
  try {
    const valid = regService.validateStaffPayload(req.body || {});
    const result = await db.query(
      `INSERT INTO staff (property_id, name, phone, category, active)
       VALUES (?, ?, ?, ?, ?)`,
      [valid.propertyId, valid.name, valid.phone, valid.category, valid.active]
    );
    await writeAuditLog(db, {
      actorId: req.user.id,
      action: 'staff.create',
      target: `staff:${result.insertId} category:${valid.category}`,
    });
    return res.status(201).json({ id: result.insertId, ...valid });
  } catch (err) {
    return next(err);
  }
});

router.patch('/staff/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid staff id');
    const existingRows = await db.query('SELECT * FROM staff WHERE id = ? LIMIT 1', [id]);
    if (!existingRows.length) throw new AppError(404, 'Technician not found');
    const cur = existingRows[0];

    const name = req.body?.name !== undefined ? safeText(req.body.name, 120) : cur.name;
    const phone = req.body?.phone !== undefined ? normalizePhone(req.body.phone) : cur.phone;
    const category = req.body?.category !== undefined ? String(req.body.category).toLowerCase() : cur.category;
    const active = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : cur.active;

    if (!name) throw new AppError(400, 'Name cannot be empty');
    if (!phone) throw new AppError(400, 'Invalid phone number');
    if (!CATEGORIES.includes(category)) throw new AppError(400, 'Invalid category');

    await db.query(
      'UPDATE staff SET name = ?, phone = ?, category = ?, active = ? WHERE id = ?',
      [name, phone, category, active, id]
    );
    await writeAuditLog(db, { actorId: req.user.id, action: 'staff.update', target: `staff:${id}` });
    return res.json({ id, name, phone, category, active });
  } catch (err) {
    return next(err);
  }
});

// --- Property settings (admin_phone used for escalations) ---
router.get('/properties', async (req, res, next) => {
  try {
    const rows = await db.query(
      'SELECT id, name, type, admin_label, admin_phone FROM properties ORDER BY id ASC'
    );
    return res.json({ properties: rows });
  } catch (err) {
    return next(err);
  }
});

router.patch('/properties/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid property id');
    const phone = normalizePhone(req.body?.admin_phone);
    if (!phone) throw new AppError(400, 'Valid admin escalation phone number is required');
    const adminLabel = req.body?.admin_label ? safeText(req.body.admin_label, 80) : null;

    if (adminLabel) {
      await db.query(
        'UPDATE properties SET admin_phone = ?, admin_label = ? WHERE id = ?',
        [phone, adminLabel, id]
      );
    } else {
      await db.query('UPDATE properties SET admin_phone = ? WHERE id = ?', [phone, id]);
    }
    await writeAuditLog(db, { actorId: req.user.id, action: 'property.update_admin_phone', target: `property:${id}` });
    const [updated] = await db.query(
      'SELECT id, name, type, admin_label, admin_phone FROM properties WHERE id = ? LIMIT 1',
      [id]
    );
    return res.json({ property: updated });
  } catch (err) {
    return next(err);
  }
});

// --- Audit log (human-readable) ---
router.get('/audit-log', async (req, res, next) => {
  try {
    const logs = await queryAuditLogs(req.query, 200);
    return res.json({ logs });
  } catch (err) {
    return next(err);
  }
});

router.get('/audit-log/export', async (req, res, next) => {
  try {
    const logs = await queryAuditLogs(req.query, 1000);
    const headers = ['Time', 'Actor', 'Role', 'Action', 'Description', 'Target'];
    const rows = logs.map((l) => [
      l.created_at ? new Date(l.created_at).toISOString() : '',
      l.actor_name || '',
      l.actor_role || '',
      l.action || '',
      l.sentence || '',
      l.target || '',
    ]);
    const csv = toCsv(headers, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="fixmate-audit-log.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(csv);
  } catch (err) {
    return next(err);
  }
});

// --- Call logs (human-readable, masked by default, filterable) ---
router.get('/call-logs', async (req, res, next) => {
  try {
    const { showFullPhone, rows } = await queryCallLogs(req.query, 200);
    return res.json({
      call_logs: rows,
      show_phones: showFullPhone,
      purposes: CALL_PURPOSES.map((p) => ({ value: p, label: PURPOSE_LABELS[p] || p })),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/call-logs/export', async (req, res, next) => {
  try {
    const { rows } = await queryCallLogs(req.query, 1000);
    const headers = [
      'Time', 'Purpose', 'Direction', 'Recipient Role', 'Recipient Name',
      'Phone', 'Ticket ID', 'Category', 'Location', 'Resident',
      'Complaint', 'Message Text', 'Result', 'Trigger', 'Call ID',
    ];
    const dataRows = rows.map((c) => [
      c.created_at ? new Date(c.created_at).toISOString() : '',
      c.purpose_label || c.purpose || '',
      c.direction || '',
      c.recipient_role || '',
      c.recipient_name || '',
      c.phone || '',
      c.ticket_id ? `#${c.ticket_id}` : '',
      c.category || '',
      c.location || '',
      c.resident_name || '',
      c.complaint_snapshot || '',
      c.message_text || '',
      c.outcome_label || c.outcome || '',
      c.trigger || '',
      c.kipps_call_id || '',
    ]);
    const csv = toCsv(headers, dataRows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="fixmate-call-logs.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(csv);
  } catch (err) {
    return next(err);
  }
});

// --- Dashboard Overview & Insights ---
router.get('/dashboard', async (req, res, next) => {
  try {
    const now = new Date();
    const timers = getTimers(config.demoMode);
    const repeatSince = new Date(now.getTime() - timers.repeatFaultWindowDays * 24 * 60 * 60 * 1000);

    const [counts] = await db.query(
      `SELECT
         SUM(CASE WHEN status IN ('open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated') THEN 1 ELSE 0 END) AS open_count,
         SUM(CASE WHEN status IN ('assigned', 'scheduled', 'in_progress', 'reopened', 'escalated') AND COALESCE(scheduled_for, due_at) < ? THEN 1 ELSE 0 END) AS late_count,
         SUM(CASE WHEN status = 'escalated' THEN 1 ELSE 0 END) AS escalated_count,
         SUM(CASE WHEN status IN ('resolved', 'closed') THEN 1 ELSE 0 END) AS fixed_count,
         AVG(CASE WHEN rating IS NOT NULL THEN rating ELSE NULL END) AS avg_rating,
         AVG(CASE WHEN resolved_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, created_at, resolved_at) ELSE NULL END) AS avg_resolution_minutes
       FROM tickets`,
      [now]
    );

    const [pendingRow] = await db.query(
      "SELECT COUNT(*) AS cnt FROM residents WHERE status = 'pending'"
    );

    const escalatedTickets = await db.query(
      `SELECT t.id, t.category, t.priority, t.status, t.location, t.zone, t.description,
              t.due_at, t.escalated_at, t.reopen_count,
              r.name AS resident_name, r.phone AS resident_phone,
              s.name AS technician_name
       FROM tickets t
       JOIN residents r ON r.id = t.resident_id
       LEFT JOIN staff s ON s.id = t.assigned_to
       WHERE t.status = 'escalated'
       ORDER BY COALESCE(t.escalated_at, t.created_at) DESC
       LIMIT 50`
    );

    const repeatFaults = await db.query(
      `SELECT t.property_id, p.name AS property_name, t.zone, t.category,
              COUNT(*) AS ticket_count,
              MAX(t.created_at) AS last_ticket_at,
              ra.last_alerted_at
       FROM tickets t
       JOIN properties p ON p.id = t.property_id
       LEFT JOIN repeat_alerts ra
         ON ra.property_id = t.property_id AND ra.zone = t.zone AND ra.category = t.category
       WHERE t.created_at >= ?
       GROUP BY t.property_id, p.name, t.zone, t.category, ra.last_alerted_at
       HAVING COUNT(*) >= ?
       ORDER BY ticket_count DESC, last_ticket_at DESC`,
      [repeatSince, timers.repeatFaultThreshold]
    );

    const categoryBreakdown = await db.query(
      `SELECT category, COUNT(*) AS cnt
       FROM tickets
       GROUP BY category
       ORDER BY cnt DESC`
    );

    return res.json({
      overview: {
        open: Number(counts?.open_count || 0),
        late: Number(counts?.late_count || 0),
        escalated: Number(counts?.escalated_count || 0),
        fixed: Number(counts?.fixed_count || 0),
        pending_approvals: Number(pendingRow?.cnt || 0),
        avg_rating: counts?.avg_rating ? Number(Number(counts.avg_rating).toFixed(2)) : null,
        avg_resolution_minutes: counts?.avg_resolution_minutes ? Math.round(Number(counts.avg_resolution_minutes)) : null,
      },
      escalated_tickets: escalatedTickets,
      repeat_faults: repeatFaults,
      category_breakdown: categoryBreakdown,
      window_days: timers.repeatFaultWindowDays,
    });
  } catch (err) {
    return next(err);
  }
});

// --- Tickets & Kipps retry queue visibility ---
router.get('/tickets', async (req, res, next) => {
  try {
    const where = ['1=1'];
    const params = [];
    if (req.query.status && TICKET_STATUSES.includes(req.query.status)) {
      where.push('t.status = ?');
      params.push(req.query.status);
    }
    if (req.query.priority && PRIORITIES.includes(req.query.priority)) {
      where.push('t.priority = ?');
      params.push(req.query.priority);
    }
    if (req.query.category && CATEGORIES.includes(req.query.category)) {
      where.push('t.category = ?');
      params.push(req.query.category);
    }
    if (req.query.search) {
      const cleanSearch = safeText(req.query.search, 80);
      const like = `%${cleanSearch}%`;
      const numericId = cleanSearch.replace(/^#/, '');
      if (/^\d+$/.test(numericId)) {
        where.push('(t.id = ? OR t.location LIKE ? OR t.description LIKE ? OR r.name LIKE ? OR s.name LIKE ? OR t.zone LIKE ?)');
        params.push(Number(numericId), like, like, like, like, like);
      } else {
        where.push('(t.location LIKE ? OR t.description LIKE ? OR r.name LIKE ? OR s.name LIKE ? OR t.zone LIKE ?)');
        params.push(like, like, like, like, like);
      }
    }

    const rows = await db.query(
      `SELECT t.*, r.name AS resident_name, r.phone AS resident_phone,
              s.name AS technician_name, s.category AS technician_category
       FROM tickets t
       JOIN residents r ON r.id = t.resident_id
       LEFT JOIN staff s ON s.id = t.assigned_to
       WHERE ${where.join(' AND ')}
       ORDER BY FIELD(t.status, 'escalated', 'reopened', 'open', 'assigned', 'scheduled', 'in_progress', 'resolved', 'closed'),
                FIELD(t.priority, 'safety', 'urgent', 'normal'),
                t.created_at DESC
       LIMIT 200`,
      params
    );
    return res.json({ tickets: rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/tickets/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid ticket id');

    const rows = await db.query(
      `SELECT t.*, r.name AS resident_name, r.phone AS resident_phone, r.identifier AS resident_identifier,
              s.name AS technician_name, s.phone AS technician_phone, s.category AS technician_category,
              p.name AS property_name, p.admin_label
       FROM tickets t
       JOIN residents r ON r.id = t.resident_id
       JOIN properties p ON p.id = t.property_id
       LEFT JOIN staff s ON s.id = t.assigned_to
       WHERE t.id = ?
       LIMIT 1`,
      [id]
    );
    if (!rows.length) throw new AppError(404, 'Ticket not found');

    const showFullPhone = isShowPhones(req.query.show_phones);
    const events = await db.query(
      `SELECT id, event_type, note, created_at
       FROM ticket_events
       WHERE ticket_id = ?
       ORDER BY id ASC`,
      [id]
    );
    const rawCallLogs = await db.query(
      `SELECT cl.id, cl.ticket_id, cl.phone, cl.direction, cl.kipps_call_id, cl.outcome,
              cl.purpose, cl.recipient_role, cl.recipient_name, cl.recipient_id,
              cl.resident_id, cl.message_text, cl.category, cl.location,
              cl.complaint_snapshot, cl.\`trigger\`, cl.attempt_no, cl.call_status, cl.deferred_until, cl.created_at,
              COALESCE(r.name, ?) AS resident_name
       FROM call_logs cl
       LEFT JOIN residents r ON r.id = cl.resident_id
       WHERE cl.ticket_id = ?
       ORDER BY cl.id ASC`,
      [rows[0].resident_name || null, id]
    );
    const callLogs = rawCallLogs.map((c) => formatCallLogRow(c, { showFullPhone }));

    // Unified chronological "Activity" view combining ticket events and calls
    const activity = [
      ...events.map((ev) => ({
        kind: 'event',
        id: ev.id,
        created_at: ev.created_at,
        title: String(ev.event_type || '').replace(/_/g, ' '),
        event_type: ev.event_type,
        detail: ev.note || '',
      })),
      ...callLogs.map((c) => ({
        kind: 'call',
        id: c.id,
        created_at: c.created_at,
        title: c.purpose_label || `${c.direction} call`,
        purpose: c.purpose,
        direction: c.direction,
        recipient_role: c.recipient_role,
        recipient_name: c.recipient_name,
        phone: c.phone,
        outcome_label: c.outcome_label,
        outcome_tone: c.outcome_tone,
        attempt_no: c.attempt_no || null,
        call_status: c.call_status || c.outcome || null,
        message_text: c.message_text,
        trigger: c.trigger,
      })),
    ].sort((a, b) => {
      const ta = new Date(a.created_at).getTime();
      const tb = new Date(b.created_at).getTime();
      if (ta !== tb) return ta - tb;
      if (a.kind !== b.kind) return a.kind === 'event' ? -1 : 1;
      return a.id - b.id;
    });

    return res.json({ ticket: rows[0], events, call_logs: callLogs, activity });
  } catch (err) {
    return next(err);
  }
});

router.get('/sync-queue', async (req, res, next) => {
  try {
    const rows = await db.query(
      `SELECT id, entity_type, entity_id, phone, status, attempts, max_attempts, last_error, next_retry_at, created_at
       FROM kipps_sync_queue
       ORDER BY id DESC
       LIMIT 100`
    );
    return res.json({ queue: rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/sync-queue/retry', async (req, res, next) => {
  try {
    const result = await kippsSync.processSyncQueue({ limit: 25 });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/scheduler/run', async (req, res, next) => {
  try {
    const result = await scheduler.runTick(new Date());
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// --- Outbound calling status banner (never exposes allowlist phone numbers) ---
router.get('/outbound-status', async (req, res, next) => {
  try {
    const status = await getOutboundStatusSummary({ db, cfg: config });
    return res.json({ ...status, demo_mode: Boolean(config.demoMode) });
  } catch (err) {
    return next(err);
  }
});

// --- Admin-only demo ticket reset (disabled unless DEMO_MODE=true; requires typed "RESET") ---
router.post('/demo/reset-tickets', async (req, res, next) => {
  try {
    const result = await resetDemoTickets({
      db,
      cfg: config,
      actorId: req.user.id,
      confirm: typeof req.body?.confirm === 'string' ? req.body.confirm : '',
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// --- Manual call trigger from ticket detail modal (honors ALL safety guards) ---
router.post('/tickets/:id/call', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid ticket id');
    const target = String(req.body?.target || '').trim().toLowerCase();
    if (!['technician', 'resident'].includes(target)) {
      throw new AppError(400, "target must be 'technician' or 'resident'");
    }

    const rows = await db.query(
      `SELECT t.*, r.name AS resident_name, r.phone AS resident_phone,
              s.name AS technician_name, s.phone AS technician_phone
       FROM tickets t
       JOIN residents r ON r.id = t.resident_id
       LEFT JOIN staff s ON s.id = t.assigned_to
       WHERE t.id = ?
       LIMIT 1`,
      [id]
    );
    if (!rows.length) throw new AppError(404, 'Ticket not found');
    const ticket = rows[0];
    const voice = getChannel('voice', { db, cfg: config });

    let callRes;
    if (target === 'technician') {
      if (!ticket.technician_phone) throw new AppError(400, 'No technician is assigned to this complaint yet.');
      callRes = await voice.notifyTechnicianAssigned({
        ticket,
        technician: { id: ticket.assigned_to, name: ticket.technician_name, phone: ticket.technician_phone },
        resident: { id: ticket.resident_id, name: ticket.resident_name, phone: ticket.resident_phone },
        trigger: 'admin',
      });
    } else {
      if (ticket.status === 'resolved') {
        callRes = await voice.askResidentConfirmation({
          ticket,
          resident: { id: ticket.resident_id, name: ticket.resident_name, phone: ticket.resident_phone },
          trigger: 'admin',
        });
      } else if (ticket.status === 'scheduled' && ticket.scheduled_for) {
        callRes = await voice.notifyResidentScheduled({
          ticket,
          resident: { id: ticket.resident_id, name: ticket.resident_name, phone: ticket.resident_phone },
          technician: { id: ticket.assigned_to, name: ticket.technician_name || 'Technician', phone: ticket.technician_phone },
          scheduledLabel: formatIstSlot(ticket.scheduled_for),
          trigger: 'admin',
        });
      } else {
        callRes = await voice.sendNotification({
          phone: ticket.resident_phone,
          recipientName: ticket.resident_name,
          recipientRole: 'resident',
          recipientId: ticket.resident_id,
          residentId: ticket.resident_id,
          purpose: 'other',
          priority: ticket.priority || 'normal',
          category: ticket.category,
          location: ticket.location,
          complaintSnapshot: ticket.description,
          trigger: 'admin',
          ticketId: ticket.id,
          message: `Namaste ${ticket.resident_name}. Ticket ${ticket.id} (${ticket.category}) par update dene ke liye call kiya ja raha hai.`,
        });
      }
    }

    await db.query(
      'INSERT INTO ticket_events (ticket_id, event_type, note) VALUES (?, ?, ?)',
      [id, 'manual_call', `Chief Warden requested call to ${target} (${callRes.outcome})`]
    );
    await writeAuditLog(db, {
      actorId: req.user.id,
      action: 'ticket.manual_call',
      target: `ticket:${id} target:${target} outcome:${callRes.outcome}`,
    });

    const oc = humanizeOutcome(callRes.outcome);
    return res.json({
      ok: Boolean(callRes.ok || callRes.mocked),
      outcome: callRes.outcome,
      outcome_label: oc.label,
      attempt_no: callRes.attemptNo || null,
      message: `Call to ${target}: ${oc.label}.`,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
