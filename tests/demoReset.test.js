const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'test';
process.env.AGENT_API_KEY = 'secret-test-agent-key';

const { resetDemoTickets, buildResetContactPayload, TICKET_TAGS_TO_REMOVE } = require('../src/services/demoReset');
const { formatAuditEntry } = require('../src/utils/callLogs');
const { createApp } = require('../src/app');

test('resetDemoTickets requires DEMO_MODE=true and exact typed confirmation "RESET"', async () => {
  const queries = [];
  const fakeDb = {
    async query(sql) {
      queries.push(sql);
      return { affectedRows: 0 };
    },
  };

  await assert.rejects(
    () => resetDemoTickets({ db: fakeDb, cfg: { demoMode: false }, actorId: 1, confirm: 'RESET' }),
    (err) => err.status === 403 && err.code === 'DEMO_MODE_REQUIRED'
  );
  assert.equal(queries.length, 0, 'must not delete anything when DEMO_MODE is false');

  for (const badConfirm of ['', 'reset', 'YES', 'RESET ']) {
    await assert.rejects(
      () => resetDemoTickets({ db: fakeDb, cfg: { demoMode: true }, actorId: 1, confirm: badConfirm }),
      (err) => err.status === 400 && err.code === 'INVALID_CONFIRMATION'
    );
  }
  assert.equal(queries.length, 0, 'must not delete anything without exact RESET');
});

test('resetDemoTickets deletes ONLY allowed tables, writes counts-only audit, and queues approved residents reset', async () => {
  const queries = [];
  const queued = [];
  const audits = [];

  const fakeDb = {
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      queries.push(s);
      if (s === 'DELETE FROM ticket_events') return { affectedRows: 12 };
      if (s === 'DELETE FROM call_logs') return { affectedRows: 8 };
      if (s === 'DELETE FROM tickets') return { affectedRows: 3 };
      if (s === 'DELETE FROM repeat_alerts') return { affectedRows: 1 };
      if (s === 'DELETE FROM kipps_sync_queue') return { affectedRows: 2 };
      if (s.includes("FROM residents WHERE status = 'approved'")) {
        return [
          { id: 10, phone: '+919829000010', name: 'Approved One', kipps_contact_id: 'uuid-10' },
          { id: 11, phone: '+919829000011', name: 'Approved Two', kipps_contact_id: null },
        ];
      }
      if (s.startsWith('INSERT INTO kipps_sync_queue')) {
        queued.push({ entityType: params[0], entityId: params[1], phone: params[2], name: params[3], payload: JSON.parse(params[4]) });
        return { insertId: queued.length };
      }
      if (s.startsWith('INSERT INTO audit_log')) {
        audits.push({ actorId: params[0], action: params[1], target: params[2] });
        return { insertId: audits.length };
      }
      throw new Error(`Unexpected SQL: ${s}`);
    },
  };

  const res = await resetDemoTickets({ db: fakeDb, cfg: { demoMode: true }, actorId: 1, confirm: 'RESET' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.deleted, {
    tickets: 3,
    ticket_events: 12,
    call_logs: 8,
    repeat_alerts: 1,
    kipps_sync_queue: 2,
  });
  assert.equal(res.residents_queued, 2);

  // Verify ONLY the 5 allowed tables were deleted (in FK-safe order)
  const deletes = queries.filter((q) => q.startsWith('DELETE '));
  assert.deepEqual(deletes, [
    'DELETE FROM ticket_events',
    'DELETE FROM call_logs',
    'DELETE FROM tickets',
    'DELETE FROM repeat_alerts',
    'DELETE FROM kipps_sync_queue',
  ]);
  assert.equal(queries.some((q) => /DELETE FROM (residents|roster|staff|users|audit_log)/i.test(q)), false);

  // Verify Kipps reset payloads keep approved-resident and remove all ticket tags
  assert.equal(queued.length, 2);
  const p0 = queued[0].payload;
  assert.equal(p0.stage, 'Registered');
  assert.deepEqual(p0.addTags, ['approved-resident']);
  for (const tag of ['electrical', 'plumbing', 'urgent', 'safety', 'escalated', 'repeat-zone', 'stage:assigned', 'stage:escalated', 'stage:closed']) {
    assert.ok(p0.removeTags.includes(tag), `must remove ticket tag ${tag}`);
  }
  assert.equal(p0.removeTags.includes('stage:registered'), false);
  assert.equal(p0.removeTags.includes('approved-resident'), false);
  assert.equal(TICKET_TAGS_TO_REMOVE.includes('stage:registered'), false);
  assert.deepEqual(buildResetContactPayload('uuid-x').existingContactId, 'uuid-x');

  // Verify single counts-only audit entry (zero PII)
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'demo.reset_tickets');
  assert.equal(audits[0].target, 'tickets:3 events:12 calls:8 repeat_alerts:1 sync_queue:2 residents_queued:2');
  assert.equal(audits[0].target.includes('9829000010'), false);
  assert.equal(audits[0].target.includes('Approved'), false);

  // Verify plain-English audit log sentence
  const entry = formatAuditEntry({
    id: 1,
    actor_id: 1,
    actor_name: 'Warden',
    actor_role: 'admin',
    actor_admin_label: 'Chief Warden',
    action: audits[0].action,
    target: audits[0].target,
    created_at: new Date().toISOString(),
  });
  assert.match(entry.sentence, /reset demo tickets \(3 tickets, 12 events, 8 calls, 1 repeat alerts cleared; 2 approved residents queued/);
});

test('POST /api/admin/demo/reset-tickets requires admin session (401)', async () => {
  const app = createApp();
  const server = app.listen(0);
  try {
    const status = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          method: 'POST',
          path: '/api/admin/demo/reset-tickets',
          headers: { 'Content-Type': 'application/json' },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        }
      );
      req.on('error', reject);
      req.write(JSON.stringify({ confirm: 'RESET' }));
      req.end();
    });
    assert.equal(status, 401);
  } finally {
    server.close();
  }
});
