/**
 * Safe, idempotent startup migrations.
 * Uses information_schema.COLUMNS and executes ALTER TABLE ... ADD COLUMN ONLY if missing,
 * so Railway deploys need no manual SQL command.
 */

const defaultDb = require('../db');

const COLUMN_MIGRATIONS = [
  {
    table: 'roster',
    column: 'email',
    alterSql: 'ALTER TABLE roster ADD COLUMN email VARCHAR(160) NULL AFTER name',
  },
  {
    table: 'residents',
    column: 'email',
    alterSql: 'ALTER TABLE residents ADD COLUMN email VARCHAR(160) NULL AFTER phone',
  },
  {
    table: 'tickets',
    column: 'availability',
    alterSql: 'ALTER TABLE tickets ADD COLUMN availability VARCHAR(200) NULL AFTER description',
  },
  {
    table: 'tickets',
    column: 'scheduled_for',
    alterSql: 'ALTER TABLE tickets ADD COLUMN scheduled_for DATETIME NULL AFTER due_at',
  },
  {
    table: 'tickets',
    column: 'scheduled_reminder_sent_at',
    alterSql: 'ALTER TABLE tickets ADD COLUMN scheduled_reminder_sent_at DATETIME NULL AFTER scheduled_for',
  },
  // Human-readable, audit-ready call_logs columns
  {
    table: 'call_logs',
    column: 'purpose',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN purpose VARCHAR(60) NULL AFTER outcome',
  },
  {
    table: 'call_logs',
    column: 'recipient_role',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN recipient_role VARCHAR(30) NULL AFTER purpose',
  },
  {
    table: 'call_logs',
    column: 'recipient_name',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN recipient_name VARCHAR(120) NULL AFTER recipient_role',
  },
  {
    table: 'call_logs',
    column: 'recipient_id',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN recipient_id INT NULL AFTER recipient_name',
  },
  {
    table: 'call_logs',
    column: 'resident_id',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN resident_id INT NULL AFTER recipient_id',
  },
  {
    table: 'call_logs',
    column: 'message_text',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN message_text VARCHAR(1000) NULL AFTER resident_id',
  },
  {
    table: 'call_logs',
    column: 'category',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN category VARCHAR(40) NULL AFTER message_text',
  },
  {
    table: 'call_logs',
    column: 'location',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN location VARCHAR(120) NULL AFTER category',
  },
  {
    table: 'call_logs',
    column: 'complaint_snapshot',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN complaint_snapshot VARCHAR(300) NULL AFTER location',
  },
  {
    table: 'call_logs',
    column: 'trigger',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN `trigger` VARCHAR(30) NULL AFTER complaint_snapshot',
  },
  // Real outbound-call workflow fields
  {
    table: 'call_logs',
    column: 'attempt_no',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN attempt_no INT NULL AFTER `trigger`',
  },
  {
    table: 'call_logs',
    column: 'call_status',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN call_status VARCHAR(40) NULL AFTER attempt_no',
  },
  {
    table: 'call_logs',
    column: 'deferred_until',
    alterSql: 'ALTER TABLE call_logs ADD COLUMN deferred_until DATETIME NULL AFTER call_status',
  },
  {
    table: 'tickets',
    column: 'missed_visit_count',
    alterSql: 'ALTER TABLE tickets ADD COLUMN missed_visit_count INT NOT NULL DEFAULT 0 AFTER reopen_count',
  },
  {
    table: 'tickets',
    column: 'confirmation_retry_at',
    alterSql: 'ALTER TABLE tickets ADD COLUMN confirmation_retry_at DATETIME NULL AFTER missed_visit_count',
  },
];

const EVENT_TO_PURPOSE = {
  technician_notified: { purpose: 'technician_assignment', trigger: 'agent' },
  reminder_sent: { purpose: 'technician_reminder', trigger: 'scheduler' },
  scheduled_reminder_sent: { purpose: 'technician_reminder', trigger: 'scheduler' },
  voice_fallback_call: { purpose: 'technician_voice_fallback', trigger: 'scheduler' },
  resident_scheduled_notified: { purpose: 'resident_schedule_notice', trigger: 'agent' },
  confirmation_requested: { purpose: 'resident_resolution_check', trigger: 'agent' },
  rating_requested: { purpose: 'resident_rating_request', trigger: 'scheduler' },
};

/**
 * Best-effort, conservative backfill of legacy call_logs rows.
 * Only fills values unambiguously supported by joined ticket/resident/staff/property rows
 * or an exact matching ticket_event within ±10 seconds. Leaves unknown fields NULL (blank).
 */
async function backfillCallLogs({ db = defaultDb } = {}) {
  const rows = await db.query(
    `SELECT cl.id, cl.ticket_id, cl.phone, cl.direction, cl.purpose,
            cl.recipient_role, cl.recipient_name, cl.recipient_id,
            cl.resident_id, cl.category, cl.location, cl.complaint_snapshot, cl.\`trigger\`,
            cl.created_at,
            t.resident_id AS t_resident_id, t.category AS t_category,
            t.location AS t_location, t.description AS t_description,
            t.assigned_to AS t_assigned_to,
            r.name AS r_name, r.phone AS r_phone,
            s.name AS s_name, s.phone AS s_phone,
            p.admin_label AS p_admin_label, p.admin_phone AS p_admin_phone
     FROM call_logs cl
     LEFT JOIN tickets t ON t.id = cl.ticket_id
     LEFT JOIN residents r ON r.id = t.resident_id
     LEFT JOIN staff s ON s.id = t.assigned_to
     LEFT JOIN properties p ON p.id = t.property_id
     WHERE cl.ticket_id IS NOT NULL
       AND (cl.purpose IS NULL OR cl.category IS NULL OR cl.recipient_role IS NULL OR cl.resident_id IS NULL)
     LIMIT 500`
  );

  let updated = 0;
  for (const row of rows) {
    let purpose = row.purpose || null;
    let trigger = row.trigger || null;
    let recipientRole = row.recipient_role || null;
    let recipientName = row.recipient_name || null;
    let recipientId = row.recipient_id || null;
    const residentId = row.resident_id || row.t_resident_id || null;
    const category = row.category || row.t_category || null;
    const location = row.location || row.t_location || null;
    const complaintSnapshot = row.complaint_snapshot
      || (row.t_description ? String(row.t_description).trim().slice(0, 300) : null);

    // Match recipient role/name strictly by exact phone match (never guess)
    if (!recipientRole) {
      if (row.r_phone && row.phone === row.r_phone) {
        recipientRole = 'resident';
        recipientName = row.r_name || null;
        recipientId = row.t_resident_id || null;
      } else if (row.s_phone && row.phone === row.s_phone) {
        recipientRole = 'technician';
        recipientName = row.s_name || null;
        recipientId = row.t_assigned_to || null;
      } else if (row.p_admin_phone && row.phone === row.p_admin_phone) {
        recipientRole = 'admin';
        recipientName = row.p_admin_label || null;
      }
    }

    // Match purpose strictly via ticket_events within ±10 seconds (leave NULL if ambiguous/missing)
    if (!purpose && row.created_at) {
      const evRows = await db.query(
        `SELECT event_type, note
         FROM ticket_events
         WHERE ticket_id = ?
           AND ABS(TIMESTAMPDIFF(SECOND, created_at, ?)) <= 10
         ORDER BY ABS(TIMESTAMPDIFF(SECOND, created_at, ?)) ASC
         LIMIT 5`,
        [row.ticket_id, row.created_at, row.created_at]
      );
      for (const ev of evRows) {
        if (ev.event_type === 'admin_voice_alert') {
          purpose = /safety/i.test(String(ev.note || '')) ? 'safety_alert' : 'chief_warden_escalation';
          trigger = trigger || (/safety/i.test(String(ev.note || '')) ? 'agent' : 'scheduler');
          break;
        }
        const mapped = EVENT_TO_PURPOSE[ev.event_type];
        if (mapped) {
          purpose = mapped.purpose;
          trigger = trigger || mapped.trigger;
          break;
        }
      }
    }

    const changed = (
      purpose !== (row.purpose || null) ||
      trigger !== (row.trigger || null) ||
      recipientRole !== (row.recipient_role || null) ||
      recipientName !== (row.recipient_name || null) ||
      recipientId !== (row.recipient_id || null) ||
      residentId !== (row.resident_id || null) ||
      category !== (row.category || null) ||
      location !== (row.location || null) ||
      complaintSnapshot !== (row.complaint_snapshot || null)
    );

    if (changed) {
      await db.query(
        `UPDATE call_logs
         SET purpose = ?, recipient_role = ?, recipient_name = ?, recipient_id = ?,
             resident_id = ?, category = ?, location = ?, complaint_snapshot = ?, \`trigger\` = ?
         WHERE id = ?`,
        [purpose, recipientRole, recipientName, recipientId, residentId, category, location, complaintSnapshot, trigger, row.id]
      );
      updated++;
    }
  }
  return { updated };
}

async function runSafeMigrations({ db = defaultDb, migrations = COLUMN_MIGRATIONS } = {}) {
  const added = [];
  for (const m of migrations) {
    const rows = await db.query(
      `SELECT 1 AS ok
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = ?
         AND COLUMN_NAME = ?
       LIMIT 1`,
      [m.table, m.column]
    );
    if (rows.length === 0) {
      await db.query(m.alterSql);
      added.push(`${m.table}.${m.column}`);
    }
  }

  // Ensure `scheduled` exists in tickets.status ENUM (safe idempotent ALTER)
  const enumRows = await db.query(
    `SELECT COLUMN_TYPE AS col_type
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'tickets'
       AND COLUMN_NAME = 'status'
     LIMIT 1`
  );
  const colType = String(enumRows[0]?.col_type || '');
  if (colType && !colType.includes("'scheduled'")) {
    await db.query(
      "ALTER TABLE tickets MODIFY COLUMN status ENUM('open', 'assigned', 'scheduled', 'in_progress', 'resolved', 'closed', 'reopened', 'escalated') NOT NULL DEFAULT 'open'"
    );
    added.push('tickets.status:scheduled');
  }

  // Best-effort backfill for legacy call_logs rows (never fails startup)
  let backfilled = 0;
  try {
    const bf = await backfillCallLogs({ db });
    backfilled = bf.updated || 0;
  } catch {
    // Non-fatal in minimal mock DBs or empty installs
  }

  return { ok: true, added, backfilled };
}

module.exports = { runSafeMigrations, backfillCallLogs, COLUMN_MIGRATIONS };
