/**
 * Admin-only demo ticket reset (strictly gated by DEMO_MODE=true and typed "RESET").
 *
 * Deletes ONLY: ticket_events, call_logs, tickets, repeat_alerts, kipps_sync_queue.
 * NEVER touches: residents, roster, staff, users, or audit_log (appends one counts-only audit entry).
 * Queues a Kipps Contact reset for every approved resident back to stage "Registered"
 * keeping `approved-resident` + `stage:registered` and stripping all ticket-related tags.
 */

const { config } = require('../config');
const defaultDb = require('../db');
const { writeAuditLog } = require('./audit');
const { CATEGORIES, PRIORITIES, ALL_STAGE_TAGS } = require('../utils/rules');
const { AppError } = require('../middleware/errors');

const TICKET_TAGS_TO_REMOVE = Object.freeze([
  ...CATEGORIES,
  ...PRIORITIES,
  'escalated',
  'repeat-zone',
  ...ALL_STAGE_TAGS.filter((t) => t !== 'stage:registered'),
]);

function buildResetContactPayload(existingContactId = null) {
  return {
    existingContactId: existingContactId || null,
    stage: 'Registered',
    addTags: ['approved-resident'],
    removeTags: [...TICKET_TAGS_TO_REMOVE],
    customFields: {
      role: 'resident',
      last_ticket_id: '',
      category: '',
      priority: '',
      scheduled_for: '',
    },
    source: 'MANUAL',
  };
}

async function resetDemoTickets({ db = defaultDb, cfg = config, actorId = null, confirm = '' } = {}) {
  if (!cfg.demoMode) {
    throw new AppError(
      403,
      'Demo reset is disabled because DEMO_MODE is not enabled.',
      'DEMO_MODE_REQUIRED'
    );
  }
  if (confirm !== 'RESET') {
    throw new AppError(
      400,
      'Please type RESET in capitals to confirm.',
      'INVALID_CONFIRMATION'
    );
  }

  // Delete strictly in FK-safe order; never touch residents, roster, staff, users, or audit_log
  const delEvents = await db.query('DELETE FROM ticket_events');
  const delCalls = await db.query('DELETE FROM call_logs');
  const delTickets = await db.query('DELETE FROM tickets');
  const delRepeats = await db.query('DELETE FROM repeat_alerts');
  const delQueue = await db.query('DELETE FROM kipps_sync_queue');

  const deleted = {
    tickets: Number(delTickets?.affectedRows || 0),
    ticket_events: Number(delEvents?.affectedRows || 0),
    call_logs: Number(delCalls?.affectedRows || 0),
    repeat_alerts: Number(delRepeats?.affectedRows || 0),
    kipps_sync_queue: Number(delQueue?.affectedRows || 0),
  };

  // Queue Kipps Contact stage/tag reset for every approved resident
  const approvedResidents = await db.query(
    "SELECT id, phone, name, kipps_contact_id FROM residents WHERE status = 'approved' ORDER BY id ASC"
  );
  const now = new Date();
  let residentsQueued = 0;

  for (const r of approvedResidents) {
    const payload = buildResetContactPayload(r.kipps_contact_id);
    await db.query(
      `INSERT INTO kipps_sync_queue
        (entity_type, entity_id, phone, name, payload_json, attempts, max_attempts, status, last_error, next_retry_at)
       VALUES (?, ?, ?, ?, ?, 0, 5, 'pending', NULL, ?)`,
      ['resident', r.id, r.phone, r.name || null, JSON.stringify(payload), now]
    );
    residentsQueued++;
  }

  // Single audit entry with counts ONLY (zero PII)
  await writeAuditLog(db, {
    actorId,
    action: 'demo.reset_tickets',
    target: `tickets:${deleted.tickets} events:${deleted.ticket_events} calls:${deleted.call_logs} repeat_alerts:${deleted.repeat_alerts} sync_queue:${deleted.kipps_sync_queue} residents_queued:${residentsQueued}`,
  });

  return {
    ok: true,
    deleted,
    residents_queued: residentsQueued,
    message: `Demo reset finished: cleared ${deleted.tickets} ticket${deleted.tickets === 1 ? '' : 's'}, ${deleted.ticket_events} event${deleted.ticket_events === 1 ? '' : 's'}, ${deleted.call_logs} call log${deleted.call_logs === 1 ? '' : 's'}, ${deleted.repeat_alerts} repeat alert${deleted.repeat_alerts === 1 ? '' : 's'}, and queued ${residentsQueued} approved resident${residentsQueued === 1 ? '' : 's'} to reset back to Registered in Kipps.`,
  };
}

module.exports = {
  TICKET_TAGS_TO_REMOVE,
  buildResetContactPayload,
  resetDemoTickets,
};
