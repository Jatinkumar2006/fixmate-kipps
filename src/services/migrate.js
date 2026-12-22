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
];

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

  return { ok: true, added };
}

module.exports = { runSafeMigrations, COLUMN_MIGRATIONS };
