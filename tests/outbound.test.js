const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'test';
process.env.AGENT_API_KEY = 'secret-test-agent-key';

const { isWithinCallWindow, evaluateOutboundGuard, getOutboundStatusSummary } = require('../src/services/outboundGuard');
const { createKippsClient } = require('../src/services/kipps');
const { createTicketService } = require('../src/services/tickets');
const { createApp } = require('../src/app');

test('outboundGuard enforces kill switch, allowlist, calling window (safety bypass), daily cap, 3 attempts, 10m spacing even in DEMO_MODE', async () => {
  const baseCfg = {
    mockCalls: false,
    demoMode: true, // even in DEMO_MODE, real calling must respect 10m spacing!
    outboundEnabled: true,
    outboundAllowlist: ['+919829000001'],
    callWindowStart: '08:00',
    callWindowEnd: '21:00',
    outboundDailyCap: 2,
  };

  const daytime = new Date('2026-12-23T10:00:00+05:30');
  const night = new Date('2026-12-23T23:30:00+05:30');

  assert.equal(isWithinCallWindow(daytime, '08:00', '21:00'), true);
  assert.equal(isWithinCallWindow(night, '08:00', '21:00'), false);

  const emptyDb = { async query() { return []; } };

  // 1. Kill switch OFF
  const gDisabled = await evaluateOutboundGuard({ db: emptyDb, cfg: { ...baseCfg, outboundEnabled: false }, phone: '+919829000001', now: daytime });
  assert.equal(gDisabled.allowed, false);
  assert.equal(gDisabled.outcome, 'outbound_disabled');

  // 2. Non-allowlisted blocked
  const gBlocked = await evaluateOutboundGuard({ db: emptyDb, cfg: baseCfg, phone: '+919829099999', now: daytime });
  assert.equal(gBlocked.allowed, false);
  assert.equal(gBlocked.outcome, 'blocked_not_allowlisted');

  // 3. Outside calling window defers normal, allows safety!
  const gDeferred = await evaluateOutboundGuard({ db: emptyDb, cfg: baseCfg, phone: '+919829000001', priority: 'normal', now: night });
  assert.equal(gDeferred.allowed, false);
  assert.equal(gDeferred.outcome, 'deferred_outside_window');
  assert.ok(gDeferred.deferredUntil instanceof Date);

  const gSafety = await evaluateOutboundGuard({ db: emptyDb, cfg: baseCfg, phone: '+919829000001', priority: 'safety', now: night });
  assert.equal(gSafety.allowed, true);
  gSafety.release();

  // 4. 10-minute spacing enforced even in DEMO_MODE when MOCK_CALLS=false
  const recentDb = {
    async query(sql) {
      if (sql.includes('SELECT id, outcome')) {
        return [{ id: 1, outcome: 'requested', created_at: new Date(daytime.getTime() - 3 * 60 * 1000).toISOString() }];
      }
      return [{ cnt: 0 }];
    },
  };
  const gCool = await evaluateOutboundGuard({ db: recentDb, cfg: baseCfg, phone: '+919829000001', ticketId: 1, purpose: 'technician_assignment', now: daytime });
  assert.equal(gCool.allowed, false);
  assert.equal(gCool.outcome, 'cooldown_active');

  // 5. Max 3 attempts reached
  const maxDb = {
    async query(sql) {
      if (sql.includes('SELECT id, outcome')) {
        return [
          { id: 3, outcome: 'no_answer', created_at: new Date(daytime.getTime() - 20 * 60 * 1000).toISOString() },
          { id: 2, outcome: 'no_answer', created_at: new Date(daytime.getTime() - 40 * 60 * 1000).toISOString() },
          { id: 1, outcome: 'no_answer', created_at: new Date(daytime.getTime() - 60 * 60 * 1000).toISOString() },
        ];
      }
      return [{ cnt: 0 }];
    },
  };
  const gMax = await evaluateOutboundGuard({ db: maxDb, cfg: baseCfg, phone: '+919829000001', ticketId: 1, purpose: 'technician_assignment', now: daytime });
  assert.equal(gMax.allowed, false);
  assert.equal(gMax.outcome, 'max_attempts_reached');

  // 6. Daily cap reached
  const capDb = {
    async query(sql) {
      if (sql.includes('SELECT COUNT(*)')) return [{ cnt: 2 }];
      return [];
    },
  };
  const gCap = await evaluateOutboundGuard({ db: capDb, cfg: baseCfg, phone: '+919829000001', ticketId: 9, purpose: 'technician_assignment', now: daytime });
  assert.equal(gCap.allowed, false);
  assert.equal(gCap.outcome, 'daily_cap_reached');

  // 7. Simultaneous call lock on same phone
  const gFirst = await evaluateOutboundGuard({ db: emptyDb, cfg: baseCfg, phone: '+919829000001', ticketId: 10, purpose: 'technician_assignment', now: daytime });
  assert.equal(gFirst.allowed, true);
  const gBusy = await evaluateOutboundGuard({ db: emptyDb, cfg: baseCfg, phone: '+919829000001', ticketId: 11, purpose: 'technician_assignment', now: daytime });
  assert.equal(gBusy.allowed, false);
  assert.equal(gBusy.outcome, 'busy_same_number');
  gFirst.release();
});

test('triggerOutboundCall polls workflow-status only when lead_uuid is returned', async () => {
  const calls = [];
  const fakeHttp = {
    async get(url) {
      calls.push({ m: 'GET', url });
      if (url.includes('/custom-fields/')) return { data: [{ id: 'cf-1', name: 'stage' }] };
      if (url.includes('/contacts/contacts/')) return { data: { results: [] } };
      if (url.includes('/workflow-status/')) return { data: { status: 'no_answer', nodes: [] } };
      return { data: {} };
    },
    async post(url) {
      calls.push({ m: 'POST', url });
      if (url.includes('/contacts/contacts/')) return { data: { id: 'c-1' } };
      if (url.includes('/campaign/webhook/')) {
        return { data: { lead_uuid: '123e4567-e89b-12d3-a456-426614174000' } };
      }
      return { data: {} };
    },
    async patch() { return { data: {} }; },
  };
  const kipps = createKippsClient({
    http: fakeHttp,
    cfg: {
      mockCalls: false,
      outboundEnabled: true,
      outboundAllowlist: ['+919829000001'],
      kipps: { baseUrl: 'https://backend.kipps.ai', apiKey: 'test-key', authPrefix: 'Api-Key', outboundCampaignUuid: 'camp-1', outboundNodeId: 'node-2' },
    },
  });
  const res = await kipps.triggerOutboundCall({ phone: '+919829000001', name: 'Tech', message: 'Hi' });
  assert.equal(res.outcome, 'no_answer');
  assert.ok(calls.some((c) => c.url.includes('/campaign/webhook/camp-1/node-2/inbound/')));
  assert.ok(calls.some((c) => c.url.includes('/campaign/leads/123e4567-e89b-12d3-a456-426614174000/workflow-status/')));
});

test('cannot_attend reassigns to another active technician (preferring allowlisted) and set_availability clears slot', async () => {
  const notified = [];
  const state = {
    ticket: {
      id: 5, property_id: 1, resident_id: 10, assigned_to: 1, category: 'electrical', priority: 'normal',
      location: 'Block A, Room 101', zone: 'Block A - Floor 1', description: 'Fan broken',
      availability: 'morning', status: 'scheduled', scheduled_for: new Date(Date.now() + 3600 * 1000).toISOString(),
      resident_name: 'Student A', resident_phone: '+919829000010', resident_kipps_contact_id: null,
      technician_name: 'Tech One', technician_phone: '+919829000001', technician_category: 'electrical',
      property_name: 'Hostel', admin_label: 'Chief Warden', admin_phone: '+919829000099',
      block_or_building: 'Block A', room_or_flat: '101',
    },
    staff: [
      { id: 1, property_id: 1, name: 'Tech One', phone: '+919829000001', category: 'electrical', active: 1, active_count: 0 },
      { id: 2, property_id: 1, name: 'Tech Two', phone: '+919829000002', category: 'electrical', active: 1, active_count: 2 },
      { id: 3, property_id: 1, name: 'Tech Allowlisted', phone: '+919829000003', category: 'electrical', active: 1, active_count: 5 },
    ],
    events: [],
  };

  const fakeDb = {
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.includes('FROM users u')) return [];
      if (s.includes('FROM staff s JOIN properties p')) {
        return state.staff.filter((x) => x.phone === params[0]).map((x) => ({ ...x, property_name: 'Hostel' }));
      }
      if (s.includes('FROM residents r JOIN properties p')) {
        if (params[0] === '+919829000010') {
          return [{ id: 10, property_id: 1, name: 'Student A', phone: '+919829000010', status: 'approved', block_or_building: 'Block A', room_or_flat: '101', zone: 'Block A - Floor 1', property_name: 'Hostel', admin_label: 'Chief Warden', admin_phone: '+919829000099' }];
        }
        return [];
      }
      if (s.includes('FROM tickets t JOIN residents r')) return [state.ticket];
      if (s.includes('FROM tickets t LEFT JOIN residents r')) return [state.ticket];
      if (s.includes('FROM tickets t LEFT JOIN staff s')) return [state.ticket];
      if (s.includes('FROM staff s LEFT JOIN tickets t')) return state.staff;
      if (s.startsWith('INSERT INTO ticket_events')) { state.events.push({ type: params[1], note: params[2] }); return { insertId: state.events.length }; }
      if (s.startsWith('UPDATE tickets SET assigned_to')) {
        state.ticket.assigned_to = params[0];
        state.ticket.status = 'assigned';
        state.ticket.scheduled_for = null;
        return { affectedRows: 1 };
      }
      if (s.startsWith('UPDATE tickets SET availability')) {
        state.ticket.availability = params[0];
        state.ticket.scheduled_for = null;
        state.ticket.status = 'assigned';
        return { affectedRows: 1 };
      }
      return [];
    },
  };

  const fakeChannel = {
    name: 'voice',
    async notifyTechnicianAssigned({ technician, ticket }) { notified.push({ to: technician.name, avail: ticket.availability }); return { ok: true, outcome: 'mock_logged' }; },
    async notifyTechnicianReopened() { return { ok: true, outcome: 'mock_logged' }; },
  };
  const svc = createTicketService({
    db: fakeDb,
    kipps: { async triggerOutboundCall() { return { ok: true, outcome: 'mock_logged' }; } },
    syncService: { async syncContactSafe() { return { ok: true, syncStatus: 'synced' }; } },
    channel: fakeChannel,
    cfg: { mockCalls: false, outboundEnabled: true, outboundAllowlist: ['+919829000003'], demoMode: true, activeChannel: 'voice', publicUrl: 'http://localhost:3000' },
  });

  // Technician 1 declines -> prefers allowlisted Tech 3!
  const dec = await svc.updateTicket({ phone: '+919829000001', ticketId: 5, cannotAttend: true, note: 'Out of station' });
  assert.equal(dec.reassigned, true);
  assert.equal(dec.technician.id, 3);
  assert.equal(notified[0].to, 'Tech Allowlisted');

  // Resident updates availability -> clears slot & notifies technician
  const av = await svc.setAvailability({ phone: '+919829000010', ticketId: 5, availability: 'evening 6-8 pm', notAvailableReason: 'In class' });
  assert.equal(av.ok, true);
  assert.match(av.availability, /evening 6-8 pm/);
  assert.equal(state.ticket.scheduled_for, null);
  assert.equal(state.ticket.status, 'assigned');
});

test('outbound admin endpoints require admin auth & getOutboundStatusSummary hides allowlist numbers', async () => {
  const sum = await getOutboundStatusSummary({
    db: { async query() { return [{ cnt: 4 }]; } },
    cfg: { mockCalls: true, outboundEnabled: false, outboundAllowlist: ['+919829000001'], outboundDailyCap: 30, callWindowStart: '08:00', callWindowEnd: '21:00' },
  });
  assert.equal(sum.real_calls_on, false);
  assert.equal(sum.allowlist_size, 1);
  assert.equal(sum.calls_today, 4);
  assert.equal(JSON.stringify(sum).includes('9829000001'), false);

  const app = createApp();
  const server = app.listen(0);
  try {
    const r1 = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/admin/outbound-status' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }).on('error', reject);
    });
    assert.equal(r1, 401);

    const r2 = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.address().port, method: 'POST', path: '/api/admin/tickets/1/call', headers: { 'Content-Type': 'application/json' } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.write(JSON.stringify({ target: 'technician' }));
      req.end();
    });
    assert.equal(r2, 401);
  } finally {
    server.close();
  }
});
