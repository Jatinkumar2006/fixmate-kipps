const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'test';
process.env.AGENT_API_KEY = 'secret-test-agent-key';

const {
  maskLast4,
  humanizeOutcome,
  redactSecrets,
  csvEscape,
  toCsv,
  buildCallMeta,
  formatCallLogRow,
  formatAuditEntry,
} = require('../src/utils/callLogs');
const { createVoiceChannel } = require('../src/services/channels/voice');
const { createWhatsAppChannel } = require('../src/services/channels/whatsapp');
const { backfillCallLogs } = require('../src/services/migrate');
const { createApp } = require('../src/app');

function makeRequest(server, method, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const req = http.request(
      { host: '127.0.0.1', port: addr.port, method, path, headers },
      (res) => {
        let out = '';
        res.on('data', (c) => { out += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('voice and whatsapp channels write all structured audit fields for each call type', async () => {
  const inserted = [];
  const fakeDb = {
    async query(sql, params) {
      if (sql.includes('INSERT INTO call_logs')) inserted.push({ sql, params });
      return { insertId: inserted.length };
    },
  };
  const fakeKipps = {
    async triggerOutboundCall() { return { ok: true, mocked: true, callId: 'mock-1', outcome: 'mock_logged' }; },
    async sendWhatsAppTemplate() { return { ok: true, mocked: true, messageId: 'wa-1', outcome: 'mock_logged' }; },
  };

  const voice = createVoiceChannel({ kipps: fakeKipps, db: fakeDb });
  const wa = createWhatsAppChannel({ kipps: fakeKipps, db: fakeDb });

  const ticket = {
    id: 7,
    resident_id: 11,
    assigned_to: 3,
    priority: 'urgent',
    category: 'electrical',
    location: 'Block A, Room 214',
    description: 'Fan making noise',
    availability: 'after 5 pm',
    scheduled_for: new Date(Date.now() + 3600 * 1000).toISOString(),
  };
  const resident = { id: 11, name: 'Test Resident', phone: '+919829000011' };
  const tech = { id: 3, name: 'Test Tech', phone: '+919829000003' };

  await voice.notifyTechnicianAssigned({ ticket, technician: tech, resident, trigger: 'agent' });
  await voice.notifyResidentScheduled({ ticket, resident, technician: tech, scheduledLabel: { day: 'aaj', time: '6' }, trigger: 'agent' });
  await voice.sendReminder({ ticket, technician: tech, purpose: 'technician_voice_fallback', trigger: 'scheduler' });
  await voice.notifyEscalation({ ticket, adminPhone: '+919829000001', adminLabel: 'Chief Warden', summary: 'Sparking!', purpose: 'safety_alert', trigger: 'agent' });
  await voice.askResidentConfirmation({ ticket, resident });
  await voice.askResidentRating({ ticket, resident });
  await voice.notifyRepeatFault({ zone: 'Block A - Floor 2', category: 'electrical', count: 3, adminPhone: '+919829000001' });
  await wa.notifyTechnicianAssigned({ ticket, technician: tech, resident });

  // params order: [ticket_id, phone, direction, call_id, outcome, purpose, recipient_role, recipient_name, recipient_id, resident_id, message_text, category, location, complaint_snapshot, trigger]
  const byPurpose = inserted.map((x) => ({
    ticket_id: x.params[0],
    outcome: x.params[4],
    purpose: x.params[5],
    recipient_role: x.params[6],
    recipient_name: x.params[7],
    recipient_id: x.params[8],
    resident_id: x.params[9],
    message_text: x.params[10],
    category: x.params[11],
    location: x.params[12],
    complaint_snapshot: x.params[13],
    trigger: x.params[14],
  }));

  assert.equal(byPurpose.length, 8);
  assert.deepEqual(byPurpose.map((r) => r.purpose), [
    'technician_assignment',
    'resident_schedule_notice',
    'technician_voice_fallback',
    'safety_alert',
    'resident_resolution_check',
    'resident_rating_request',
    'repeat_fault_alert',
    'technician_assignment',
  ]);
  assert.equal(byPurpose[0].recipient_role, 'technician');
  assert.equal(byPurpose[0].recipient_id, 3);
  assert.equal(byPurpose[0].resident_id, 11);
  assert.equal(byPurpose[0].outcome, 'mock_logged');
  assert.match(byPurpose[0].message_text, /Fan making noise/);
  assert.equal(byPurpose[2].trigger, 'scheduler');
  assert.equal(byPurpose[3].recipient_role, 'admin');
  assert.equal(byPurpose[6].ticket_id, null);
  assert.equal(byPurpose[6].location, 'Block A - Floor 2');
  assert.equal(byPurpose[7].outcome, 'wa:mock_logged');
});

test('maskLast4, humanizeOutcome, redactSecrets, and length caps protect call logs', () => {
  assert.equal(maskLast4('+919829012345'), '••••2345');
  assert.equal(maskLast4('12'), '••••');

  assert.deepEqual(humanizeOutcome('mock_logged'), { label: 'Simulated (demo mode)', tone: 'info' });
  assert.deepEqual(humanizeOutcome('wa:mock_logged'), { label: 'WhatsApp — Simulated (demo mode)', tone: 'info' });
  assert.deepEqual(humanizeOutcome('blocked_not_allowlisted'), { label: 'Blocked (not on allowlist)', tone: 'warn' });
  assert.deepEqual(humanizeOutcome('triggered_via_campaign_webhook'), { label: 'Sent', tone: 'ok' });

  const scrubbed = redactSecrets('Hello Bearer eyJhbGciOiJIUzI1NiJ9.abcdef x-api-key: supersecret123');
  assert.equal(scrubbed.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(scrubbed.includes('supersecret123'), false);
  assert.match(scrubbed, /\[REDACTED\]/);

  const meta = buildCallMeta({
    phone: '+919829012345',
    messageText: 'x'.repeat(1500),
    complaintSnapshot: 'y'.repeat(500),
    purpose: 'not_a_real_purpose',
    recipientRole: 'weird',
    trigger: 'unknown',
  });
  assert.equal(meta.message_text.length, 1000);
  assert.equal(meta.complaint_snapshot.length, 300);
  assert.equal(meta.purpose, 'other');
  assert.equal(meta.recipient_role, 'other');
  assert.equal(meta.trigger, 'system');
});

test('formatCallLogRow masks phone by default and reveals only when showFullPhone=true', () => {
  const row = {
    id: 1,
    ticket_id: 5,
    phone: '+919829012345',
    direction: 'outbound',
    outcome: 'mock_logged',
    purpose: 'technician_assignment',
    recipient_role: 'technician',
    recipient_name: 'Ramesh',
    message_text: 'Ticket 5...',
    created_at: new Date().toISOString(),
  };
  const masked = formatCallLogRow(row);
  assert.equal(masked.phone, '••••2345');
  assert.equal(masked.outcome_label, 'Simulated (demo mode)');
  assert.equal(masked.purpose_label, 'Job assigned to technician');

  const full = formatCallLogRow(row, { showFullPhone: true });
  assert.equal(full.phone, '+919829012345');
});

test('csvEscape prevents formula injection (= + - @) and quotes commas/newlines', () => {
  assert.equal(csvEscape('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(csvEscape('+919829012345'), `'+919829012345`);
  assert.equal(csvEscape('-1+2'), `'-1+2`);
  assert.equal(csvEscape('@SUM(A1:A2)'), `'@SUM(A1:A2)`);
  assert.equal(csvEscape('hello, world'), '"hello, world"');
  const csv = toCsv(['Phone', 'Note'], [['+919829012345', '=1+1']]);
  assert.equal(csv, "Phone,Note\r\n'+919829012345,'=1+1");
});

test('formatAuditEntry renders plain-English sentences and strips deleted PII', () => {
  const maps = {
    residents: new Map([[12, 'Gaur Jatin']]),
    staff: new Map([[4, 'Ramesh Kumar']]),
    properties: new Map([[1, 'MBM Boys Hostel']]),
  };
  const appr = formatAuditEntry({
    id: 1,
    actor_id: 1,
    actor_name: 'Admin User',
    actor_role: 'admin',
    actor_admin_label: 'Chief Warden',
    action: 'resident.approve',
    target: 'resident:12 phone:+91XXXXXX3188 kipps:synced',
    created_at: new Date().toISOString(),
  }, maps);
  assert.match(appr.sentence, /Chief Warden.*approved resident Gaur Jatin/);
  assert.deepEqual(appr.target_link, { type: 'resident', id: 12, label: 'Gaur Jatin (#12)' });

  const del = formatAuditEntry({
    id: 2,
    actor_id: 1,
    actor_name: 'Admin User',
    actor_role: 'admin',
    action: 'resident.delete',
    target: 'resident:12 phone:+919829012345 name:Secret',
    created_at: new Date().toISOString(),
  }, maps);
  assert.equal(del.sentence.includes('Gaur Jatin'), false);
  assert.equal(del.sentence.includes('9829012345'), false);
  assert.equal(del.target, 'resident:12');
});

test('backfillCallLogs populates unambiguous matches and leaves unknown fields NULL', async () => {
  const updates = [];
  const fakeDb = {
    async query(sql, params) {
      if (sql.includes('FROM call_logs cl')) {
        return [
          {
            id: 10,
            ticket_id: 2,
            phone: '+919829000003',
            direction: 'outbound',
            purpose: null,
            recipient_role: null,
            recipient_name: null,
            recipient_id: null,
            resident_id: null,
            category: null,
            location: null,
            complaint_snapshot: null,
            trigger: null,
            created_at: '2026-12-22T10:00:00Z',
            t_resident_id: 5,
            t_category: 'electrical',
            t_location: 'Block A, Room 214',
            t_description: 'Fan broken',
            t_assigned_to: 3,
            r_name: 'Resident A',
            r_phone: '+919829000005',
            s_name: 'Tech B',
            s_phone: '+919829000003',
            p_admin_label: 'Chief Warden',
            p_admin_phone: '+919829000001',
          },
          {
            id: 11,
            ticket_id: 2,
            phone: '+919999999999', // does not match any party -> leave role/name/purpose NULL!
            direction: 'outbound',
            purpose: null,
            recipient_role: null,
            recipient_name: null,
            recipient_id: null,
            resident_id: null,
            category: null,
            location: null,
            complaint_snapshot: null,
            trigger: null,
            created_at: '2026-12-22T11:00:00Z',
            t_resident_id: 5,
            t_category: 'electrical',
            t_location: 'Block A, Room 214',
            t_description: 'Fan broken',
            t_assigned_to: 3,
            r_name: 'Resident A',
            r_phone: '+919829000005',
            s_name: 'Tech B',
            s_phone: '+919829000003',
            p_admin_label: 'Chief Warden',
            p_admin_phone: '+919829000001',
          },
        ];
      }
      if (sql.includes('FROM ticket_events')) {
        // Return matching event only for row 10's timestamp
        if (params[1] === '2026-12-22T10:00:00Z') {
          return [{ event_type: 'technician_notified', note: 'Notified Tech B' }];
        }
        return [];
      }
      if (sql.startsWith('UPDATE call_logs')) {
        updates.push(params);
        return { affectedRows: 1 };
      }
      return [];
    },
  };

  const res = await backfillCallLogs({ db: fakeDb });
  assert.equal(res.updated, 2);

  // Row 10: exact tech phone + matching event -> filled
  assert.equal(updates[0][0], 'technician_assignment');
  assert.equal(updates[0][1], 'technician');
  assert.equal(updates[0][2], 'Tech B');
  assert.equal(updates[0][3], 3);
  assert.equal(updates[0][4], 5);

  // Row 11: unknown phone + no matching event -> purpose, recipient_role, recipient_name, trigger remain NULL
  assert.equal(updates[1][0], null);
  assert.equal(updates[1][1], null);
  assert.equal(updates[1][2], null);
  assert.equal(updates[1][3], null);
  assert.equal(updates[1][8], null);
});

test('call-logs, audit-log, and CSV export endpoints require admin authentication', async () => {
  const app = createApp();
  const server = app.listen(0);
  try {
    for (const url of [
      '/api/admin/call-logs',
      '/api/admin/call-logs/export',
      '/api/admin/call-logs/export?show_phones=true',
      '/api/admin/audit-log',
      '/api/admin/audit-log/export',
    ]) {
      const r = await makeRequest(server, 'GET', url);
      assert.equal(r.status, 401, `${url} must require admin auth`);
    }
  } finally {
    server.close();
  }
});
