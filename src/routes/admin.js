const express = require('express');
const db = require('../db');
const regService = require('../services/registration');
const { requireAdmin } = require('../middleware/auth');
const { writeAuditLog } = require('../services/audit');
const { normalizePhone } = require('../utils/phone');
const { safeText } = require('../utils/csv');
const { AppError } = require('../middleware/errors');
const { CATEGORIES } = require('../utils/rules');
const kippsSync = require('../services/kippsSync');
const scheduler = require('../services/scheduler');

const router = express.Router();

// All routes below require authenticated admin (Chief Warden / Society Manager / Facility Manager)
router.use(requireAdmin);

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
    return res.json({ residents });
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
      `SELECT id, property_id, identifier, name, block_or_building, room_or_flat, zone, department_or_year, created_at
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

// --- Audit log ---
router.get('/audit-log', async (req, res, next) => {
  try {
    const rows = await db.query(
      `SELECT a.id, a.actor_id, u.name AS actor_name, a.action, a.target, a.created_at
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_id
       ORDER BY a.created_at DESC
       LIMIT 100`
    );
    return res.json({ logs: rows });
  } catch (err) {
    return next(err);
  }
});

// --- Recent call logs (shows MOCK_CALLS entries cleanly) ---
router.get('/call-logs', async (req, res, next) => {
  try {
    const rows = await db.query(
      `SELECT id, ticket_id, phone, direction, kipps_call_id, outcome, created_at
       FROM call_logs
       ORDER BY created_at DESC
       LIMIT 100`
    );
    return res.json({ call_logs: rows });
  } catch (err) {
    return next(err);
  }
});

// --- Tickets & Kipps retry queue visibility ---
router.get('/tickets', async (req, res, next) => {
  try {
    const rows = await db.query(
      `SELECT t.*, r.name AS resident_name, r.phone AS resident_phone,
              s.name AS technician_name, s.category AS technician_category
       FROM tickets t
       JOIN residents r ON r.id = t.resident_id
       LEFT JOIN staff s ON s.id = t.assigned_to
       ORDER BY t.created_at DESC
       LIMIT 200`
    );
    return res.json({ tickets: rows });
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

module.exports = router;
