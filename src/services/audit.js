const defaultDb = require('../db');

async function writeAuditLog(db, { actorId = null, action, target = null }) {
  const client = db || defaultDb;
  await client.query(
    'INSERT INTO audit_log (actor_id, action, target) VALUES (?, ?, ?)',
    [actorId, String(action).slice(0, 100), target ? String(target).slice(0, 255) : null]
  );
}

module.exports = { writeAuditLog };
