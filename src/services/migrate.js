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
  return { ok: true, added };
}

module.exports = { runSafeMigrations, COLUMN_MIGRATIONS };
