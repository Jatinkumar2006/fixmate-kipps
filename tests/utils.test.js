const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizePhone, hashGuardianPhone, maskPhone } = require('../src/utils/phone');
const { parseCsv } = require('../src/utils/csv');
const {
  CONTACT_STAGES,
  stageToTag,
  getTimers,
  computeDueAt,
  validateScheduledFor,
  formatIstSlot,
  classifyComplaint,
  deriveZone,
} = require('../src/utils/rules');

test('normalizePhone converts Indian formats to E.164', () => {
  assert.equal(normalizePhone('9829012345'), '+919829012345');
  assert.equal(normalizePhone('09829012345'), '+919829012345');
  assert.equal(normalizePhone('91 98290-12345'), '+919829012345');
  assert.equal(normalizePhone('+91 (98290) 12345'), '+919829012345');
  assert.equal(normalizePhone('00919829012345'), '+919829012345');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizePhone(''), null);
  assert.equal(normalizePhone(null), null);
});

test('hashGuardianPhone is deterministic per normalized phone & never returns raw number', () => {
  const h1 = hashGuardianPhone('9829990001', 'test-salt');
  const h2 = hashGuardianPhone('+91 98299-90001', 'test-salt');
  const h3 = hashGuardianPhone('+919829990002', 'test-salt');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.equal(h1.length, 64);
  assert.equal(h1.includes('9829990001'), false);
  assert.equal(maskPhone('+919829012345'), '+91XXXXXX2345');
});

test('parseCsv handles aliases, quoted fields, BOM, and detects guardian columns', () => {
  const csv = '\uFEFFroll_no,full_name,block,room,guardian_phone\nMBM01,"Sharma, Aarav",Block A,214,+919829990001\n';
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed.droppedColumns, ['guardian_phone']);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].identifier, 'MBM01');
  assert.equal(parsed.rows[0].name, 'Sharma, Aarav');
  assert.equal(parsed.rows[0].block_or_building, 'Block A');
  assert.equal(parsed.rows[0].room_or_flat, '214');
});

test('rules: stages map cleanly to mirrored stage: tags', () => {
  assert.equal(CONTACT_STAGES.includes('Registered'), true);
  assert.equal(stageToTag('Registered'), 'stage:registered');
  assert.equal(stageToTag('New complaint'), 'stage:new-complaint');
  assert.equal(stageToTag('In progress'), 'stage:in-progress');
  assert.equal(stageToTag('Escalated'), 'stage:escalated');
});

test('rules: DEMO_MODE shrinks timers properly', () => {
  const prod = getTimers(false);
  const demo = getTimers(true);
  assert.equal(prod.dueMinutes.normal, 1440);
  assert.equal(demo.dueMinutes.normal, 2);
  const now = new Date('2026-12-21T10:00:00.000Z');
  assert.equal(computeDueAt('normal', true, now).toISOString(), '2026-12-21T10:02:00.000Z');
  assert.equal(computeDueAt('safety', true, now).toISOString(), now.toISOString());
});

test('rules: classifyComplaint detects category and safety/urgent priorities', () => {
  assert.deepEqual(classifyComplaint('mere room ka fan kharab hai'), {
    category: 'electrical',
    priority: 'normal',
  });
  assert.deepEqual(classifyComplaint('bathroom ka nal leak ho raha hai'), {
    category: 'plumbing',
    priority: 'normal',
  });
  assert.deepEqual(classifyComplaint('wifi nahi chal raha kal exam hai'), {
    category: 'wifi',
    priority: 'urgent',
  });
  assert.deepEqual(classifyComplaint('switch se sparking ho rahi hai'), {
    category: 'electrical',
    priority: 'safety',
  });
  assert.deepEqual(classifyComplaint('mess ka gas smell aa raha hai'), {
    category: 'cleaning',
    priority: 'safety',
  });
});

test('deriveZone builds Block + Floor zone string', () => {
  assert.equal(deriveZone('Block A', '214'), 'Block A - Floor 2');
  assert.equal(deriveZone('Tower B', '12'), 'Tower B - Ground/1');
});

test('validateScheduledFor enforces ISO format, future time, and 7-day limit in Asia/Kolkata', () => {
  const now = new Date('2026-12-22T09:00:00.000Z'); // 14:30 IST
  assert.equal(validateScheduledFor('not-a-date', now).ok, false);
  assert.equal(validateScheduledFor('2026-12-22T14:00:00+05:30', now).ok, false); // past
  assert.equal(validateScheduledFor('2026-12-30T14:00:00+05:30', now).ok, false); // >7 days
  const ok = validateScheduledFor('2026-12-23T17:00', now); // naive -> IST
  assert.equal(ok.ok, true);
  assert.equal(ok.date.toISOString(), '2026-12-23T11:30:00.000Z');
  const label = formatIstSlot(ok.date, now);
  assert.equal(label.day, 'kal');
  assert.match(label.time, /5:00/i);
});
