const test = require('node:test');
const assert = require('node:assert/strict');

const { createRegistrationService } = require('../src/services/registration');
const { createKippsClient } = require('../src/services/kipps');
const { hashGuardianPhone } = require('../src/utils/phone');

function createMockDb() {
  const state = {
    properties: [
      { id: 1, name: 'MBM Boys Hostel, Jodhpur', type: 'hostel', admin_label: 'Chief Warden', admin_phone: '+919829000001' },
    ],
    roster: [
      {
        id: 1,
        property_id: 1,
        identifier: 'MBM2024CS003',
        name: 'Kartik Joshi',
        block_or_building: 'Block A',
        room_or_flat: '216',
        zone: 'Block A - Floor 2',
        department_or_year: 'CSE - 2nd Year',
      },
    ],
    guardianHashes: new Set([hashGuardianPhone('+919829990003', 'unit-salt')]),
    residents: [],
    auditLog: [],
    callLogs: [],
    nextResidentId: 1,
    nextRosterId: 2,
  };

  const db = {
    state,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('SELECT id, name, type, admin_label, admin_phone FROM properties')) {
        return state.properties.filter((p) => p.id === params[0]);
      }
      if (s.includes('FROM roster WHERE property_id = ? AND UPPER(identifier) = ?')) {
        return state.roster.filter((r) => r.property_id === params[0] && r.identifier.toUpperCase() === params[1]);
      }
      if (s.includes('FROM roster WHERE property_id = ? AND identifier = ?')) {
        return state.roster.filter((r) => r.property_id === params[0] && r.identifier === params[1]);
      }
      if (s.startsWith('SELECT id FROM guardian_phone_hashes')) {
        return state.guardianHashes.has(params[1]) ? [{ id: 1 }] : [];
      }
      if (s.startsWith('INSERT IGNORE INTO guardian_phone_hashes')) {
        state.guardianHashes.add(params[1]);
        return { affectedRows: 1 };
      }
      if (s.startsWith('INSERT INTO roster')) {
        state.roster.push({
          id: state.nextRosterId++,
          property_id: params[0],
          identifier: params[1],
          name: params[2],
          email: params[3],
          block_or_building: params[4],
          room_or_flat: params[5],
          zone: params[6],
          department_or_year: params[7],
        });
        return { insertId: state.nextRosterId - 1 };
      }
      if (s.startsWith('UPDATE roster SET')) {
        const entry = state.roster.find((r) => r.id === params[6]);
        if (entry) {
          Object.assign(entry, {
            name: params[0],
            email: params[1],
            block_or_building: params[2],
            room_or_flat: params[3],
            zone: params[4],
            department_or_year: params[5],
          });
        }
        return { affectedRows: 1 };
      }
      if (s.startsWith('SELECT id, status FROM residents WHERE phone = ?')) {
        return state.residents.filter((r) => r.phone === params[0]).map((r) => ({ id: r.id, status: r.status }));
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
          rejection_reason: null,
          kipps_contact_id: null,
          kipps_sync_status: null,
        };
        state.residents.push(row);
        return { insertId: row.id };
      }
      if (s.includes('FROM residents r JOIN properties p ON p.id = r.property_id WHERE r.id = ?')) {
        const r = state.residents.find((x) => x.id === params[0]);
        if (!r) return [];
        const p = state.properties.find((x) => x.id === r.property_id);
        return [{ ...r, property_name: p.name, property_type: p.type, admin_label: p.admin_label }];
      }
      if (s.startsWith('UPDATE residents SET name = ?, email = ?, identifier = ?, block_or_building = ?')) {
        const r = state.residents.find((x) => x.id === params[7]);
        if (r) {
          Object.assign(r, {
            name: params[0],
            email: params[1],
            identifier: params[2],
            block_or_building: params[3],
            room_or_flat: params[4],
            zone: params[5],
            status: 'approved',
            rejection_reason: null,
            approved_by: params[6],
          });
        }
        return { affectedRows: 1 };
      }
      if (s.startsWith("UPDATE residents SET status = 'rejected'")) {
        const r = state.residents.find((x) => x.id === params[2]);
        if (r) Object.assign(r, { status: 'rejected', rejection_reason: params[0] });
        return { affectedRows: 1 };
      }
      if (s.startsWith("UPDATE residents SET status = 'blocked'")) {
        const r = state.residents.find((x) => x.id === params[2]);
        if (r) Object.assign(r, { status: 'blocked', rejection_reason: params[0] });
        return { affectedRows: 1 };
      }
      if (s.startsWith('UPDATE residents SET kipps_contact_id = ?, kipps_sync_status = ?')) {
        const r = state.residents.find((x) => x.id === params[2]);
        if (r) Object.assign(r, { kipps_contact_id: params[0], kipps_sync_status: params[1] });
        return { affectedRows: 1 };
      }
      if (s.startsWith("SELECT id FROM residents WHERE status = 'pending' AND roster_match = 1")) {
        return state.residents.filter((r) => r.status === 'pending' && r.roster_match === 1).map((r) => ({ id: r.id }));
      }
      if (s.startsWith('INSERT INTO audit_log')) {
        state.auditLog.push({ actorId: params[0], action: params[1], target: params[2] });
        return { insertId: state.auditLog.length };
      }
      if (s.startsWith('INSERT INTO call_logs')) {
        if (params.length >= 15) {
          state.callLogs.push({
            ticket_id: params[0],
            phone: params[1],
            direction: params[2],
            kipps_call_id: params[3],
            outcome: params[4],
            purpose: params[5],
            recipient_role: params[6],
            recipient_name: params[7],
            recipient_id: params[8],
            resident_id: params[9],
            message_text: params[10],
            category: params[11],
            location: params[12],
            complaint_snapshot: params[13],
            trigger: params[14],
          });
        } else {
          state.callLogs.push({ phone: params[0], direction: params[1], kipps_call_id: params[2], outcome: params[3] });
        }
        return { insertId: state.callLogs.length };
      }
      throw new Error(`Unhandled mock SQL: ${s}`);
    },
  };

  return db;
}

function createMockHttp() {
  const calls = [];
  const contacts = new Map();
  const customFields = [];

  const http = {
    calls,
    contacts,
    customFields,
    async get(url, opts) {
      calls.push({ method: 'GET', url, opts });
      if (url.endsWith('/custom-fields/')) return { data: customFields };
      if (url.includes('/contacts/contacts/?') || opts?.params?.search) {
        const phone = opts?.params?.search;
        const results = [...contacts.values()].filter((c) => c.phone_number === phone);
        return { data: { count: results.length, results } };
      }
      const match = url.match(/\/contacts\/contacts\/([^/]+)\/$/);
      if (match && contacts.has(match[1])) return { data: contacts.get(match[1]) };
      const err = new Error('Not Found');
      err.response = { status: 404 };
      throw err;
    },
    async post(url, body, opts) {
      calls.push({ method: 'POST', url, body, opts });
      if (url.endsWith('/custom-fields/')) {
        const f = { id: 'cf-stage-1', ...body };
        customFields.push(f);
        return { data: f };
      }
      if (url.endsWith('/contacts/contacts/')) {
        const c = { id: `uuid-${contacts.size + 1}`, ...body };
        contacts.set(c.id, c);
        // Simulate OpenAPI omitting id in POST response to test search fallback
        return { data: { ...body } };
      }
      if (url.includes('/campaign/webhook/')) {
        return { data: { workflow_id: 'wf-exec-123' } };
      }
      return { data: {} };
    },
    async patch(url, body, opts) {
      calls.push({ method: 'PATCH', url, body, opts });
      const match = url.match(/\/contacts\/contacts\/([^/]+)\/$/);
      if (match && contacts.has(match[1])) {
        const next = { ...contacts.get(match[1]), ...body };
        contacts.set(match[1], next);
        return { data: next };
      }
      return { data: body };
    },
  };
  return http;
}

const baseCfg = {
  mockCalls: true,
  security: { guardianHashSalt: 'unit-salt', csvMaxBytes: 2 * 1024 * 1024, csvMaxRows: 5000 },
  kipps: {
    baseUrl: 'https://backend.kipps.ai',
    apiKey: 'fake-unit-test-key',
    authScheme: 'Api-Key',
    orgId: '',
    outboundCampaignUuid: 'camp-uuid-999',
  },
};

test('registration matches roster and normalizes phone', async () => {
  const db = createMockDb();
  const kipps = createKippsClient({ http: createMockHttp(), cfg: baseCfg });
  const svc = createRegistrationService({ db, kipps, cfg: baseCfg });

  const res = await svc.registerResident({
    property_id: 1,
    identifier: 'mbm2024cs003',
    name: 'Wrong Typed Name',
    block_or_building: 'Block Z',
    room_or_flat: '999',
    phone: '9829012345',
  });

  assert.equal(res.status, 'pending');
  assert.equal(res.roster_match, true);
  assert.equal(res.name, 'Kartik Joshi'); // pre-filled from roster
  assert.equal(res.block_or_building, 'Block A');
  assert.equal(res.room_or_flat, '216');
  assert.equal(res.phone, '+919829012345');
  assert.match(res.message, /Chief Warden/);
});

test('registration blocks duplicate phone and guardian phone', async () => {
  const db = createMockDb();
  const kipps = createKippsClient({ http: createMockHttp(), cfg: baseCfg });
  const svc = createRegistrationService({ db, kipps, cfg: baseCfg });

  await assert.rejects(
    () => svc.registerResident({
      property_id: 1,
      identifier: 'MBM2024CS003',
      name: 'Kartik Joshi',
      block_or_building: 'Block A',
      room_or_flat: '216',
      phone: '9829990003', // guardian number hashed in mock DB
    }),
    (err) => err.code === 'GUARDIAN_NUMBER_BLOCKED' && /guardian's number/.test(err.message)
  );

  await svc.registerResident({
    property_id: 1,
    identifier: 'MBM2024NEW99',
    name: 'New Student',
    block_or_building: 'Block B',
    room_or_flat: '105',
    phone: '9829055555',
  });

  await assert.rejects(
    () => svc.registerResident({
      property_id: 1,
      identifier: 'MBM2024NEW100',
      name: 'Another',
      block_or_building: 'Block B',
      room_or_flat: '106',
      phone: '+91 98290-55555',
    }),
    (err) => err.code === 'DUPLICATE_PHONE'
  );
});

test('approve upserts Kipps Contact with stage single_select + mirrored stage:registered tag and logs MOCK_CALL', async () => {
  const db = createMockDb();
  const http = createMockHttp();
  const kipps = createKippsClient({ http, cfg: { ...baseCfg, mockCalls: true } });
  const svc = createRegistrationService({ db, kipps, cfg: { ...baseCfg, mockCalls: true } });

  const reg = await svc.registerResident({
    property_id: 1,
    identifier: 'MBM2024CS003',
    name: 'Kartik Joshi',
    block_or_building: 'Block A',
    room_or_flat: '216',
    phone: '9829012345',
  });

  const approved = await svc.approveResident(reg.id, { actorId: 1, sendConfirmation: true });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.kipps_sync_status, 'synced');
  assert.equal(approved.kipps_contact_id, 'uuid-1');

  // Verify `stage` single_select custom field was created
  assert.equal(http.customFields.length, 1);
  assert.equal(http.customFields[0].name, 'stage');
  assert.equal(http.customFields[0].type, 'single_select');

  // Verify Contact has custom_fields.stage AND mirrored tag `stage:registered`
  const contact = http.contacts.get('uuid-1');
  assert.equal(contact.custom_fields.stage, 'Registered');
  assert.equal(contact.custom_fields.identifier, 'MBM2024CS003');
  assert.ok(contact.tags.includes('approved-resident'));
  assert.ok(contact.tags.includes('stage:registered'));

  // Verify MOCK_CALLS=true logged call instead of hitting campaign webhook
  assert.equal(approved.confirmation_call.mocked, true);
  assert.equal(db.state.callLogs.length, 1);
  assert.equal(db.state.callLogs[0].outcome, 'mock_logged');
  assert.equal(db.state.callLogs[0].purpose, 'registration_confirmation');
  assert.equal(db.state.callLogs[0].recipient_role, 'resident');
  assert.equal(db.state.callLogs[0].trigger, 'admin');
  assert.match(db.state.callLogs[0].message_text, /FixMate active ho gaya/);
  assert.equal(http.calls.some((c) => c.url.includes('/campaign/webhook/')), false);
});

test('triggerOutboundCall hits Kipps campaign webhook when MOCK_CALLS=false, OUTBOUND_ENABLED=true, and phone is allowlisted', async () => {
  const http = createMockHttp();
  const kipps = createKippsClient({
    http,
    cfg: { ...baseCfg, mockCalls: false, outboundEnabled: true, outboundAllowlist: ['+919829012345'] },
  });

  const call = await kipps.triggerOutboundCall({
    phone: '+919829012345',
    name: 'Kartik Joshi',
    message: 'Ticket 42 assigned',
    context: { ticket_id: 42 },
  });

  assert.equal(call.ok, true);
  assert.equal(call.mocked, false);
  assert.equal(call.callId, 'wf-exec-123');
  assert.equal(call.outcome, 'requested');

  const upsertCall = http.calls.find((c) => c.url.endsWith('/api/v1/contacts/contacts/') && c.method === 'POST');
  assert.ok(upsertCall, 'callee must be upserted as Kipps Contact before triggering webhook');
  const webhookCall = http.calls.find((c) => c.url.includes('/campaign/webhook/camp-uuid-999/inbound/'));
  assert.ok(webhookCall);
  assert.equal(webhookCall.body.phone_number, '+919829012345');
  assert.equal(webhookCall.body.ticket_id, 42);
});

test('reject, block, bulk approve, and CSV import dropping guardian column', async () => {
  const db = createMockDb();
  const http = createMockHttp();
  const kipps = createKippsClient({ http, cfg: baseCfg });
  const svc = createRegistrationService({ db, kipps, cfg: baseCfg });

  const csv = [
    'identifier,name,block,room,zone,department_or_year,guardian_phone',
    'MBM2024ME099,Rahul Saini,Block B,102,Block B - Floor 1,ME - 1st,+919829888888',
  ].join('\n');

  const imp = await svc.importRosterCsv(1, csv, 1);
  assert.equal(imp.inserted, 1);
  assert.deepEqual(imp.guardian_columns_dropped, ['guardian_phone']);
  assert.equal(imp.guardian_hashes_stored, 1);

  // Raw guardian number must NOT exist in roster
  const importedRow = db.state.roster.find((r) => r.identifier === 'MBM2024ME099');
  assert.equal(JSON.stringify(importedRow).includes('9829888888'), false);

  // Guardian number must now be blocked on registration
  await assert.rejects(
    () => svc.registerResident({
      property_id: 1,
      identifier: 'MBM2024ME099',
      name: 'Rahul Saini',
      block_or_building: 'Block B',
      room_or_flat: '102',
      phone: '9829888888',
    }),
    (err) => err.code === 'GUARDIAN_NUMBER_BLOCKED'
  );

  // Register matched + unmatched residents
  const rMatched = await svc.registerResident({
    property_id: 1,
    identifier: 'MBM2024ME099',
    phone: '9829077777',
  });
  const rUnmatched = await svc.registerResident({
    property_id: 1,
    identifier: 'MBM2024UNKNOWN',
    name: 'Manual User',
    block_or_building: 'Block C',
    room_or_flat: '301',
    phone: '9829066666',
  });

  // Bulk approve approves ONLY roster-matched pending residents
  const bulk = await svc.bulkApproveRosterMatched({ propertyId: 1, actorId: 1 });
  assert.equal(bulk.approved_count, 1);
  assert.equal(bulk.results[0].id, rMatched.id);

  // Reject then block unmatched resident
  const rej = await svc.rejectResident(rUnmatched.id, { actorId: 1, reason: 'No ID card' });
  assert.equal(rej.status, 'rejected');
  const blk = await svc.blockResident(rUnmatched.id, { actorId: 1, reason: 'Spam' });
  assert.equal(blk.status, 'blocked');
});

test('email flows end-to-end: CSV import ignores reference_phone, register pre-fills email, approve syncs email to Kipps', async () => {
  const db = createMockDb();
  const http = createMockHttp();
  const kipps = createKippsClient({ http, cfg: baseCfg });
  const svc = createRegistrationService({ db, kipps, cfg: baseCfg });

  const csv = [
    'identifier,name,block,room,zone,department_or_year,email,reference_phone',
    'DEMO2026A1,Demo Student,Block A,101,Block A - Floor 1,CSE,demo.student@example.com,+919829555111',
  ].join('\n');

  const initialHashCount = db.state.guardianHashes.size;
  const imp = await svc.importRosterCsv(1, csv, 1);
  assert.equal(imp.inserted, 1);
  assert.equal(imp.guardian_hashes_stored, 0);
  assert.equal(db.state.guardianHashes.size, initialHashCount);

  const imported = db.state.roster.find((r) => r.identifier === 'DEMO2026A1');
  assert.equal(imported.email, 'demo.student@example.com');
  assert.equal(JSON.stringify(imported).includes('9829555111'), false);

  // Invalid email rejected cleanly
  await assert.rejects(
    () => svc.registerResident({
      property_id: 1,
      identifier: 'DEMO2026A1',
      phone: '9829555111',
      email: 'not-an-email',
    }),
    (err) => err.code === 'INVALID_EMAIL'
  );

  // Register using own number (NOT blocked because reference_phone is not guardian_phone)
  const reg = await svc.registerResident({
    property_id: 1,
    identifier: 'DEMO2026A1',
    phone: '9829555111',
  });
  assert.equal(reg.email, 'demo.student@example.com'); // pre-filled from roster

  // Approve -> Kipps Contact receives `email`
  const appr = await svc.approveResident(reg.id, { actorId: 1 });
  assert.equal(appr.email, 'demo.student@example.com');
  const createdContact = [...http.contacts.values()].find((c) => c.phone_number === '+919829555111');
  assert.equal(createdContact.email, 'demo.student@example.com');
});

test('runSafeMigrations adds missing columns only and is idempotent', async () => {
  const { runSafeMigrations } = require('../src/services/migrate');
  const existingCols = new Set(['roster.email']);
  const alters = [];
  const fakeDb = {
    async query(sql, params = []) {
      if (sql.includes('COLUMN_TYPE')) {
        return [{ col_type: "enum('open','assigned','in_progress','resolved','closed','reopened','escalated')" }];
      }
      if (sql.includes('information_schema.COLUMNS')) {
        return existingCols.has(`${params[0]}.${params[1]}`) ? [{ ok: 1 }] : [];
      }
      if (sql.startsWith('ALTER TABLE')) {
        alters.push(sql);
        if (sql.includes('roster ADD COLUMN email')) existingCols.add('roster.email');
        if (sql.includes('residents ADD COLUMN email')) existingCols.add('residents.email');
        if (sql.includes('tickets ADD COLUMN availability')) existingCols.add('tickets.availability');
        if (sql.includes('tickets ADD COLUMN scheduled_for')) existingCols.add('tickets.scheduled_for');
        if (sql.includes('tickets ADD COLUMN scheduled_reminder_sent_at')) existingCols.add('tickets.scheduled_reminder_sent_at');
        for (const col of ['purpose', 'recipient_role', 'recipient_name', 'recipient_id', 'resident_id', 'message_text', 'category', 'location', 'complaint_snapshot', 'trigger', 'attempt_no', 'call_status', 'deferred_until']) {
          if (sql.includes(`call_logs ADD COLUMN ${col} `) || sql.includes(`call_logs ADD COLUMN \`${col}\``)) {
            existingCols.add(`call_logs.${col}`);
          }
        }
        if (sql.includes('tickets ADD COLUMN missed_visit_count')) existingCols.add('tickets.missed_visit_count');
        if (sql.includes('tickets ADD COLUMN confirmation_retry_at')) existingCols.add('tickets.confirmation_retry_at');
        return {};
      }
      return [];
    },
  };

  const r1 = await runSafeMigrations({ db: fakeDb });
  assert.deepEqual(r1.added, [
    'residents.email',
    'tickets.availability',
    'tickets.scheduled_for',
    'tickets.scheduled_reminder_sent_at',
    'call_logs.purpose',
    'call_logs.recipient_role',
    'call_logs.recipient_name',
    'call_logs.recipient_id',
    'call_logs.resident_id',
    'call_logs.message_text',
    'call_logs.category',
    'call_logs.location',
    'call_logs.complaint_snapshot',
    'call_logs.trigger',
    'call_logs.attempt_no',
    'call_logs.call_status',
    'call_logs.deferred_until',
    'tickets.missed_visit_count',
    'tickets.confirmation_retry_at',
    'tickets.status:scheduled',
  ]);
  assert.equal(alters.length, 20);

  // Switch COLUMN_TYPE mock to include 'scheduled' on re-run
  fakeDb.query = async (sql, params = []) => {
    if (sql.includes('COLUMN_TYPE')) {
      return [{ col_type: "enum('open','assigned','scheduled','in_progress','resolved','closed','reopened','escalated')" }];
    }
    if (sql.includes('information_schema.COLUMNS')) {
      return existingCols.has(`${params[0]}.${params[1]}`) ? [{ ok: 1 }] : [];
    }
    if (sql.startsWith('ALTER TABLE')) alters.push(sql);
    return [];
  };

  const r2 = await runSafeMigrations({ db: fakeDb });
  assert.deepEqual(r2.added, []);
  assert.equal(alters.length, 20);
});
