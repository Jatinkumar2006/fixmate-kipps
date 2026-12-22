const test = require('node:test');
const assert = require('node:assert/strict');

const { createTicketService } = require('../src/services/tickets');
const { createKippsSyncService } = require('../src/services/kippsSync');
const { createKippsClient } = require('../src/services/kipps');
const { hashGuardianPhone } = require('../src/utils/phone');

function createTicketMockDb() {
  const state = {
    properties: [
      { id: 1, name: 'MBM Boys Hostel, Jodhpur', type: 'hostel', admin_label: 'Chief Warden', admin_phone: '+919829000001' },
    ],
    roster: [
      {
        id: 1, property_id: 1, identifier: 'MBM2024CS010', name: 'Dev Joshi', email: 'dev@example.com',
        block_or_building: 'Block A', room_or_flat: '110', zone: 'Block A - Floor 1',
      },
    ],
    guardianHashes: new Set([hashGuardianPhone('+919829990010', 'unit-salt')]),
    auditLog: [],
    nextResidentId: 10,
    users: [
      { id: 1, property_id: 1, role: 'admin', name: 'Chief Warden', phone: '+919829000001', status: 'active' },
    ],
    staff: [
      { id: 1, property_id: 1, name: 'Ramesh Electrical', phone: '+919829100001', category: 'electrical', active: 1 },
      { id: 2, property_id: 1, name: 'Mohan Electrical', phone: '+919829100009', category: 'electrical', active: 1 },
      { id: 3, property_id: 1, name: 'Suresh Plumbing', phone: '+919829100002', category: 'plumbing', active: 1 },
    ],
    residents: [
      {
        id: 1, property_id: 1, name: 'Aarav Sharma', phone: '+919829200001', identifier: 'MBM2024CS001',
        block_or_building: 'Block A', room_or_flat: '214', zone: 'Block A - Floor 2', status: 'approved', kipps_contact_id: null,
      },
      {
        id: 2, property_id: 1, name: 'Rohan Verma', phone: '+919829200002', identifier: 'MBM2024CS002',
        block_or_building: 'Block A', room_or_flat: '215', zone: 'Block A - Floor 2', status: 'approved', kipps_contact_id: null,
      },
      {
        id: 3, property_id: 1, name: 'Ankit Pending', phone: '+919829200003', identifier: 'MBM2024EE001',
        block_or_building: 'Block A', room_or_flat: '302', zone: 'Block A - Floor 3', status: 'pending', kipps_contact_id: null,
      },
      {
        id: 4, property_id: 1, name: 'Vikash Blocked', phone: '+919829200004', identifier: 'MBM2024ZZ001',
        block_or_building: 'Block B', room_or_flat: '101', zone: 'Block B - Floor 1', status: 'blocked', kipps_contact_id: null,
      },
    ],
    tickets: [],
    ticketEvents: [],
    callLogs: [],
    syncQueue: [],
    nextTicketId: 1,
    nextQueueId: 1,
  };

  const activeSet = new Set(['open', 'assigned', 'in_progress', 'reopened', 'escalated']);

  const db = {
    state,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.includes("FROM users u JOIN properties p") && s.includes("u.role = 'admin'")) {
        return state.users
          .filter((u) => u.phone === params[0] && u.role === 'admin' && u.status === 'active')
          .map((u) => ({ ...u, property_name: state.properties[0].name, admin_label: state.properties[0].admin_label }));
      }
      if (s.includes('FROM staff s JOIN properties p') && s.includes('WHERE s.phone = ?')) {
        return state.staff
          .filter((st) => st.phone === params[0] && st.active === 1)
          .map((st) => ({ ...st, property_name: state.properties[0].name }));
      }
      if (s.includes('FROM residents r JOIN properties p') && s.includes('WHERE r.phone = ?')) {
        return state.residents
          .filter((r) => r.phone === params[0])
          .map((r) => ({
            ...r,
            property_name: state.properties[0].name,
            property_type: state.properties[0].type,
            admin_label: state.properties[0].admin_label,
            admin_phone: state.properties[0].admin_phone,
          }));
      }
      if (s.includes('FROM residents r JOIN properties p') && s.includes("WHERE UPPER(r.identifier) = ? AND r.status = 'approved'")) {
        return state.residents
          .filter((r) => r.identifier.toUpperCase() === params[0] && r.status === 'approved')
          .map((r) => ({
            ...r,
            property_name: state.properties[0].name,
            property_type: state.properties[0].type,
            admin_label: state.properties[0].admin_label,
            admin_phone: state.properties[0].admin_phone,
          }));
      }
      if (s.includes('FROM tickets t LEFT JOIN residents r ON r.id = t.resident_id WHERE t.assigned_to = ?')) {
        return state.tickets.filter((t) => t.assigned_to === params[0] && activeSet.has(t.status));
      }
      if (s.includes('FROM tickets t LEFT JOIN staff s') && s.includes('WHERE t.resident_id = ? AND t.category = ?')) {
        return state.tickets
          .filter((t) => t.resident_id === params[0] && t.category === params[1] && activeSet.has(t.status))
          .map((t) => ({ ...t, technician_name: state.staff.find((x) => x.id === t.assigned_to)?.name || null }));
      }
      if (s.includes('FROM tickets t LEFT JOIN staff s') && s.includes('WHERE t.resident_id = ?')) {
        return state.tickets
          .filter((t) => t.resident_id === params[0] && activeSet.has(t.status))
          .map((t) => ({ ...t, technician_name: state.staff.find((x) => x.id === t.assigned_to)?.name || null }));
      }
      if (s.includes('FROM staff s LEFT JOIN tickets t') && s.includes('AND s.category = ?')) {
        return state.staff
          .filter((st) => st.property_id === params[0] && st.active === 1 && st.category === params[1])
          .map((st) => ({
            ...st,
            active_count: state.tickets.filter((t) => t.assigned_to === st.id && activeSet.has(t.status)).length,
          }))
          .sort((a, b) => a.active_count - b.active_count || a.id - b.id)
          .slice(0, 1);
      }
      if (s.includes('FROM staff s LEFT JOIN tickets t') && s.includes("s.category = 'other'")) {
        return [];
      }
      if (s.startsWith('SELECT COUNT(*) AS cnt FROM tickets WHERE property_id = ? AND zone = ? AND category = ?')) {
        const cnt = state.tickets.filter((t) => t.property_id === params[0] && t.zone === params[1] && t.category === params[2]).length;
        return [{ cnt }];
      }
      if (s.startsWith('INSERT INTO tickets')) {
        const row = {
          id: state.nextTicketId++,
          property_id: params[0],
          resident_id: params[1],
          location: params[2],
          zone: params[3],
          category: params[4],
          priority: params[5],
          description: params[6],
          availability: params[7],
          channel: params[8],
          status: params[9],
          assigned_to: params[10],
          due_at: params[11],
          scheduled_for: null,
          escalated_at: params[12],
        };
        state.tickets.push(row);
        return { insertId: row.id };
      }
      if (s.startsWith('INSERT INTO ticket_events')) {
        state.ticketEvents.push({ ticket_id: params[0], event_type: params[1], note: params[2] });
        return { insertId: state.ticketEvents.length };
      }
      if (s.startsWith('INSERT INTO call_logs')) {
        state.callLogs.push({ ticket_id: params[0], phone: params[1], direction: params[2], kipps_call_id: params[3], outcome: params[4] });
        return { insertId: state.callLogs.length };
      }
      if (s.startsWith('UPDATE residents SET kipps_contact_id = ?, kipps_sync_status = ? WHERE id = ?')) {
        const r = state.residents.find((x) => x.id === params[2]);
        if (r) Object.assign(r, { kipps_contact_id: params[0], kipps_sync_status: params[1] });
        return { affectedRows: 1 };
      }
      if (s.startsWith('INSERT INTO kipps_sync_queue')) {
        const q = {
          id: state.nextQueueId++,
          entity_type: params[0],
          entity_id: params[1],
          phone: params[2],
          name: params[3],
          payload_json: params[4],
          attempts: 1,
          max_attempts: params[5],
          status: 'pending',
          last_error: params[6],
          next_retry_at: params[7],
        };
        state.syncQueue.push(q);
        return { insertId: q.id };
      }
      if (s.includes('FROM kipps_sync_queue WHERE status = \'pending\'')) {
        return state.syncQueue.filter((q) => q.status === 'pending');
      }
      if (s.startsWith("UPDATE kipps_sync_queue SET status = 'synced'")) {
        const q = state.syncQueue.find((x) => x.id === params[0]);
        if (q) Object.assign(q, { status: 'synced', last_error: null });
        return { affectedRows: 1 };
      }
      if (s.includes('FROM tickets t JOIN residents r') && s.includes('WHERE t.id = ?')) {
        return state.tickets
          .filter((t) => t.id === params[0])
          .map((t) => ({
            ...t,
            resident_name: state.residents.find((r) => r.id === t.resident_id)?.name,
            resident_phone: state.residents.find((r) => r.id === t.resident_id)?.phone,
            technician_name: state.staff.find((x) => x.id === t.assigned_to)?.name || null,
          }));
      }
      if (s.startsWith('SELECT id, name, type, admin_label FROM properties')) {
        return state.properties.filter((p) => p.id === params[0]);
      }
      if (s.startsWith('SELECT id, status, name FROM residents WHERE phone = ?')) {
        return state.residents.filter((r) => r.phone === params[0]);
      }
      if (s.startsWith('SELECT id FROM guardian_phone_hashes')) {
        return state.guardianHashes.has(params[1]) ? [{ id: 1 }] : [];
      }
      if (s.includes('FROM roster WHERE property_id = ? AND UPPER(identifier) = ?')) {
        return state.roster.filter((r) => r.property_id === params[0] && r.identifier.toUpperCase() === params[1]);
      }
      if (s.startsWith('INSERT INTO residents')) {
        const row = {
          id: state.nextResidentId++,
          property_id: params[0],
          name: params[1],
          phone: params[2],
          email: params[3],
          identifier: params[4],
          block_or_building: params[5],
          room_or_flat: params[6],
          zone: params[7],
          status: 'pending',
          roster_match: params[8],
          kipps_contact_id: null,
        };
        state.residents.push(row);
        return { insertId: row.id };
      }
      if (s.startsWith('INSERT INTO audit_log')) {
        state.auditLog.push({ actorId: params[0], action: params[1], target: params[2] });
        return { insertId: state.auditLog.length };
      }
      throw new Error(`Unhandled mock SQL: ${s}`);
    },
  };
  return db;
}

function createFakeKipps({ shouldFail = false } = {}) {
  const synced = [];
  const calls = [];
  return {
    synced,
    calls,
    setShouldFail(v) { shouldFail = v; },
    async upsertContact(payload) {
      if (shouldFail) return { ok: false, skipped: false, error: 'kipps_http_503' };
      synced.push(payload);
      return { ok: true, contactId: `k-${payload.phone}`, stage: payload.stage, stageTag: `stage:${String(payload.stage).toLowerCase()}` };
    },
    async triggerOutboundCall(payload) {
      calls.push(payload);
      return { ok: true, mocked: true, callId: `mock-${calls.length}`, outcome: 'mock_logged' };
    },
  };
}

const cfg = {
  publicUrl: 'https://fixmate.test',
  demoMode: true,
  mockCalls: true,
  activeChannel: 'voice',
};

test('getContext enforces role-based access control', async () => {
  const db = createTicketMockDb();
  const svc = createTicketService({ db, kipps: createFakeKipps(), cfg });

  const admin = await svc.getContext('+919829000001');
  assert.equal(admin.allowed, true);
  assert.equal(admin.role, 'admin');

  const tech = await svc.getContext('+919829100001');
  assert.equal(tech.allowed, true);
  assert.equal(tech.role, 'technician');

  const approved = await svc.getContext('9829200001');
  assert.equal(approved.allowed, true);
  assert.equal(approved.role, 'resident');

  const pending = await svc.getContext('+919829200003');
  assert.equal(pending.allowed, false);
  assert.match(pending.message, /approve nahi hua/);
  assert.match(pending.message, /Chief Warden/);

  const blocked = await svc.getContext('+919829200004');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.status, 'blocked');

  const unknown = await svc.getContext('+919829999999');
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.role, 'unknown');
  assert.equal(unknown.next_step, 'offer_registration');
  assert.match(unknown.message, /fixmate\.test\/register/);
});

test('createTicket creates, de-dups, workload-balances, syncs Contact stage/tags, and notifies via MOCK_CALLS', async () => {
  const db = createTicketMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });

  // Pending caller cannot create ticket
  const denied = await svc.createTicket({ phone: '+919829200003', description: 'fan broken' });
  assert.equal(denied.created, false);
  assert.equal(db.state.tickets.length, 0);

  // Resident 1 creates electrical ticket
  const t1 = await svc.createTicket({ phone: '+919829200001', description: 'mere room ka fan kharab hai' });
  assert.equal(t1.created, true);
  assert.equal(t1.ticket.category, 'electrical');
  assert.equal(t1.ticket.priority, 'normal');
  assert.equal(t1.ticket.status, 'assigned');
  assert.equal(t1.technician.id, 1); // Ramesh Electrical
  assert.equal(kipps.synced[0].stage, 'Assigned');
  assert.ok(kipps.synced[0].addTags.includes('electrical'));
  assert.ok(kipps.synced[0].addTags.includes('approved-resident'));
  assert.equal(t1.notifications.technician.mocked, true);
  assert.equal(db.state.callLogs[0].outcome, 'mock_logged');

  // De-dup: same resident, same open category returns existing ticket
  const dup = await svc.createTicket({ phone: '+919829200001', description: 'light bhi kharab hai' });
  assert.equal(dup.created, false);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.ticket.id, t1.ticket.id);
  assert.equal(db.state.tickets.length, 1);

  // Workload balance: Resident 2 electrical ticket picks Mohan (0 open) instead of Ramesh (1 open)
  const t2 = await svc.createTicket({ phone: '+919829200002', description: 'tube light not working' });
  assert.equal(t2.created, true);
  assert.equal(t2.technician.id, 2); // Mohan Electrical
});

test('createTicket immediately escalates safety issues and calls admin', async () => {
  const db = createTicketMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });

  const res = await svc.createTicket({ phone: '+919829200001', description: 'switch se sparking ho rahi hai' });
  assert.equal(res.created, true);
  assert.equal(res.ticket.priority, 'safety');
  assert.equal(res.ticket.status, 'escalated');
  assert.equal(res.escalated_immediately, true);
  assert.equal(kipps.synced[0].stage, 'Escalated');
  assert.ok(res.notifications.safety_admin_call.ok);
  assert.ok(kipps.calls.some((c) => c.phone === '+919829000001')); // Chief Warden called
});

test('createTicket flags repeat-zone on 3rd ticket in same zone & category', async () => {
  const db = createTicketMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });

  // Seed 2 existing electrical tickets in Block A - Floor 2 (closed so de-dup doesn't trigger)
  db.state.tickets.push(
    { id: 10, property_id: 1, resident_id: 1, zone: 'Block A - Floor 2', category: 'electrical', status: 'closed' },
    { id: 11, property_id: 1, resident_id: 2, zone: 'Block A - Floor 2', category: 'electrical', status: 'closed' }
  );

  const res = await svc.createTicket({ phone: '+919829200001', description: 'fan not working again' });
  assert.equal(res.created, true);
  assert.equal(res.repeat_fault, true);
  assert.ok(kipps.synced[0].addTags.includes('repeat-zone'));
});

test('failure-safe retry: ticket saved when Kipps is down, queued, then synced on retry', async () => {
  const db = createTicketMockDb();
  const kipps = createFakeKipps({ shouldFail: true });
  const syncService = createKippsSyncService({ db, kipps });
  const svc = createTicketService({ db, kipps, syncService, cfg });

  const res = await svc.createTicket({ phone: '+919829200001', description: 'bathroom ka nal leak ho raha hai' });
  assert.equal(res.created, true); // ticket NOT lost!
  assert.equal(res.kipps_sync.queued, true);
  assert.equal(res.kipps_sync.syncStatus, 'queued_retry');
  assert.equal(db.state.syncQueue.length, 1);
  assert.equal(db.state.syncQueue[0].status, 'pending');

  // Kipps recovers -> processSyncQueue succeeds
  kipps.setShouldFail(false);
  const retry = await syncService.processSyncQueue();
  assert.equal(retry.synced, 1);
  assert.equal(db.state.syncQueue[0].status, 'synced');
  assert.equal(kipps.synced[0].stage, 'Assigned');
});

test('getTicketStatus enforces resident ownership', async () => {
  const db = createTicketMockDb();
  const svc = createTicketService({ db, kipps: createFakeKipps(), cfg });

  const t = await svc.createTicket({ phone: '+919829200001', description: 'fan broken' });
  const own = await svc.getTicketStatus({ phone: '+919829200001', ticketId: t.ticket.id });
  assert.equal(own.ok, true);

  const other = await svc.getTicketStatus({ phone: '+919829200002', ticketId: t.ticket.id });
  assert.equal(other.ok, false);
  assert.equal(other.allowed, false);
});

test('identifier fallback resolves approved residents only when ALLOW_IDENTIFIER_FALLBACK=true', async () => {
  const db = createTicketMockDb();
  const kipps = createFakeKipps();
  const svcOn = createTicketService({ db, kipps, cfg: { ...cfg, allowIdentifierFallback: true } });

  // Approved resident with Unknown phone -> resolves and returns normalized phone
  const okCtx = await svcOn.getContext('Unknown', { identifier: 'mbm2024cs001' });
  assert.equal(okCtx.allowed, true);
  assert.equal(okCtx.phone, '+919829200001');
  assert.equal(okCtx.used_identifier_fallback, true);

  // Empty phone without identifier asks for roll/flat number
  const askCtx = await svcOn.getContext('');
  assert.equal(askCtx.allowed, false);
  assert.equal(askCtx.status, 'missing_phone');

  // Pending & blocked identifiers are refused
  const pendingCtx = await svcOn.getContext('{{phone_number}}', { identifier: 'MBM2024EE001' });
  assert.equal(pendingCtx.allowed, false);
  const blockedCtx = await svcOn.getContext('Unknown', { identifier: 'MBM2024ZZ001' });
  assert.equal(blockedCtx.allowed, false);

  // createTicket works via identifier fallback
  const created = await svcOn.createTicket({
    phone: 'Unknown',
    identifier: 'MBM2024CS001',
    description: 'fan kharab hai',
  });
  assert.equal(created.created, true);
  assert.equal(kipps.synced.at(-1).phone, '+919829200001');

  // Disabled when ALLOW_IDENTIFIER_FALLBACK=false
  const svcOff = createTicketService({ db, kipps, cfg: { ...cfg, allowIdentifierFallback: false } });
  const denied = await svcOff.getContext('Unknown', { identifier: 'MBM2024CS001' });
  assert.equal(denied.allowed, false);
  assert.equal(denied.status, 'identifier_fallback_disabled');
});

test('requestRegistration handles roster match, manual check, duplicate, guardian block, and never auto-approves', async () => {
  const db = createTicketMockDb();
  const svc = createTicketService({
    db,
    kipps: createFakeKipps(),
    cfg: { ...cfg, security: { guardianHashSalt: 'unit-salt' } },
  });

  // Invalid / Unknown phone rejected
  const badPhone = await svc.requestRegistration({ phone: 'Unknown', identifier: 'MBM2024CS010' });
  assert.equal(badPhone.ok, false);
  assert.equal(badPhone.code, 'INVALID_PHONE');

  // Guardian phone blocked
  const guardian = await svc.requestRegistration({ phone: '9829990010', identifier: 'MBM2024CS010' });
  assert.equal(guardian.ok, false);
  assert.equal(guardian.code, 'GUARDIAN_NUMBER_BLOCKED');

  // Duplicate approved phone rejected clearly
  const dup = await svc.requestRegistration({ phone: '9829200001', identifier: 'MBM2024CS010' });
  assert.equal(dup.ok, false);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.code, 'ALREADY_APPROVED');

  // Roster-matched new caller -> creates PENDING using roster details (never auto-approves)
  const matched = await svc.requestRegistration({ phone: '9829300010', identifier: 'mbm2024cs010' });
  assert.equal(matched.ok, true);
  assert.equal(matched.created, true);
  assert.equal(matched.status, 'pending');
  assert.equal(matched.roster_match, true);
  assert.equal(matched.name, 'Dev Joshi');
  assert.equal(matched.room_or_flat, '110');
  assert.match(matched.message, /Chief Warden/);

  // Non-roster without name asks for name
  const needName = await svc.requestRegistration({ phone: '9829300011', identifier: 'MBM2024NEW77' });
  assert.equal(needName.ok, false);
  assert.equal(needName.code, 'NEED_NAME');

  // Non-roster with name -> creates PENDING with roster_match=false
  const manual = await svc.requestRegistration({ phone: '9829300011', identifier: 'MBM2024NEW77', name: 'Karan New' });
  assert.equal(manual.ok, true);
  assert.equal(manual.status, 'pending');
  assert.equal(manual.roster_match, false);
  assert.equal(manual.name, 'Karan New');

  // Repeating same pending phone rejected
  const dupPending = await svc.requestRegistration({ phone: '9829300011', identifier: 'MBM2024NEW77', name: 'Karan New' });
  assert.equal(dupPending.ok, false);
  assert.equal(dupPending.duplicate, true);
  assert.equal(dupPending.status, 'pending');
});
