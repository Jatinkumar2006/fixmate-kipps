const test = require('node:test');
const assert = require('node:assert/strict');

const { createTicketService } = require('../src/services/tickets');
const { createScheduler } = require('../src/services/scheduler');

function createLifecycleMockDb() {
  const activeSet = new Set(['open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated']);
  const syncActiveSet = new Set(['open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated', 'resolved']);
  const state = {
    properties: [
      { id: 1, name: 'MBM Boys Hostel, Jodhpur', type: 'hostel', admin_label: 'Chief Warden', admin_phone: '+919829000001' },
    ],
    users: [
      { id: 1, property_id: 1, role: 'admin', name: 'Chief Warden', phone: '+919829000001', status: 'active' },
    ],
    staff: [
      { id: 1, property_id: 1, name: 'Ramesh Electrical', phone: '+919829100001', category: 'electrical', active: 1 },
      { id: 2, property_id: 1, name: 'Suresh Plumbing', phone: '+919829100002', category: 'plumbing', active: 1 },
    ],
    residents: [
      {
        id: 1, property_id: 1, name: 'Aarav Sharma', phone: '+919829200001', identifier: 'MBM2024CS001',
        block_or_building: 'Block A', room_or_flat: '214', zone: 'Block A - Floor 2', status: 'approved', kipps_contact_id: 'k-1',
      },
      {
        id: 2, property_id: 1, name: 'Rohan Verma', phone: '+919829200002', identifier: 'MBM2024CS002',
        block_or_building: 'Block A', room_or_flat: '215', zone: 'Block A - Floor 2', status: 'approved', kipps_contact_id: 'k-2',
      },
    ],
    tickets: [],
    ticketEvents: [],
    callLogs: [],
    repeatAlerts: [],
    nextTicketId: 1,
  };

  function joinTicket(t) {
    const r = state.residents.find((x) => x.id === t.resident_id);
    const s = state.staff.find((x) => x.id === t.assigned_to);
    const p = state.properties.find((x) => x.id === t.property_id);
    return {
      ...t,
      resident_name: r?.name,
      resident_phone: r?.phone,
      resident_identifier: r?.identifier,
      block_or_building: r?.block_or_building,
      room_or_flat: r?.room_or_flat,
      resident_kipps_contact_id: r?.kipps_contact_id,
      technician_name: s?.name || null,
      technician_phone: s?.phone || null,
      technician_category: s?.category || null,
      property_name: p?.name,
      admin_label: p?.admin_label,
      admin_phone: p?.admin_phone,
    };
  }

  return {
    state,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.includes("FROM users u JOIN properties p") && s.includes("u.role = 'admin'")) {
        return state.users.filter((u) => u.phone === params[0]).map((u) => ({ ...u, property_name: state.properties[0].name, admin_label: 'Chief Warden' }));
      }
      if (s.includes('FROM staff s JOIN properties p') && s.includes('WHERE s.phone = ?')) {
        return state.staff.filter((x) => x.phone === params[0]).map((x) => ({ ...x, property_name: state.properties[0].name }));
      }
      if (s.includes('FROM residents r JOIN properties p') && s.includes('WHERE r.phone = ?')) {
        return state.residents.filter((r) => r.phone === params[0]).map((r) => ({ ...r, property_name: state.properties[0].name, property_type: 'hostel', admin_label: 'Chief Warden', admin_phone: '+919829000001' }));
      }
      if (s.includes('FROM tickets t LEFT JOIN residents r ON r.id = t.resident_id WHERE t.assigned_to = ?')) return state.tickets.filter((t) => t.assigned_to === params[0] && activeSet.has(t.status)).map(joinTicket);
      if (s.includes('FROM tickets WHERE resident_id = ? AND status IN')) {
        return state.tickets
          .filter((t) => t.resident_id === params[0] && syncActiveSet.has(t.status))
          .sort((a, b) => b.id - a.id)
          .slice(0, 1);
      }
      if (s.includes("FROM tickets WHERE resident_id = ? AND status = 'closed'")) {
        return state.tickets
          .filter((t) => t.resident_id === params[0] && t.status === 'closed')
          .sort((a, b) => b.id - a.id)
          .slice(0, 1);
      }
      if (s.includes('FROM tickets t LEFT JOIN staff s') && s.includes('WHERE t.resident_id = ? AND t.category = ?')) return state.tickets.filter((t) => t.resident_id === params[0] && t.category === params[1] && activeSet.has(t.status));
      if (s.includes('FROM tickets t LEFT JOIN staff s') && s.includes('WHERE t.resident_id = ?')) return state.tickets.filter((t) => t.resident_id === params[0] && activeSet.has(t.status));
      if (s.includes('FROM staff s LEFT JOIN tickets t') && s.includes('AND s.category = ?')) return state.staff.filter((x) => x.category === params[1]).map((x) => ({ ...x, active_count: 0 }));
      if (s.startsWith('SELECT COUNT(*) AS cnt FROM tickets WHERE property_id = ? AND zone = ? AND category = ?')) {
        return [{ cnt: state.tickets.filter((t) => t.property_id === params[0] && t.zone === params[1] && t.category === params[2]).length }];
      }
      if (s.startsWith('SELECT ticket_id FROM call_logs WHERE kipps_call_id = ?')) {
        return state.callLogs.filter((c) => c.kipps_call_id === params[0] && c.ticket_id !== null).map((c) => ({ ticket_id: c.ticket_id }));
      }
      if (s.startsWith('INSERT INTO tickets')) {
        const t = {
          id: state.nextTicketId++, property_id: params[0], resident_id: params[1], location: params[2],
          zone: params[3], category: params[4], priority: params[5], description: params[6],
          availability: params[7], channel: params[8], status: params[9], assigned_to: params[10],
          due_at: params[11], scheduled_for: null, scheduled_reminder_sent_at: null,
          reminder_sent_at: null, voice_fallback_sent_at: null, escalated_at: params[12],
          resolved_at: null, closed_at: null, rating_requested_at: null, reopen_count: 0, rating: null, created_at: new Date(),
        };
        state.tickets.push(t);
        return { insertId: t.id };
      }
      if (s.startsWith('INSERT INTO ticket_events')) { state.ticketEvents.push({ ticket_id: params[0], event_type: params[1], note: params[2] }); return { insertId: state.ticketEvents.length }; }
      if (s.startsWith('INSERT INTO call_logs')) { state.callLogs.push({ ticket_id: params[0], phone: params[1], direction: params[2], kipps_call_id: params[3], outcome: params[4] }); return { insertId: state.callLogs.length }; }
      if (s.startsWith('SELECT event_type, note, created_at FROM ticket_events WHERE ticket_id = ?')) return state.ticketEvents.filter((e) => e.ticket_id === params[0]);
      if (s.includes('FROM tickets t JOIN residents r ON r.id = t.resident_id JOIN properties p ON p.id = t.property_id LEFT JOIN staff s ON s.id = t.assigned_to WHERE t.id = ?')) {
        const t = state.tickets.find((x) => x.id === params[0]);
        return t ? [joinTicket(t)] : [];
      }
      if (s.startsWith('SELECT id, admin_label, admin_phone FROM properties')) return state.properties.filter((p) => p.id === params[0]);
      if (s.startsWith("UPDATE tickets SET status = 'scheduled'")) {
        const t = state.tickets.find((x) => x.id === params[1]);
        if (t) Object.assign(t, { status: 'scheduled', scheduled_for: params[0], scheduled_reminder_sent_at: null });
        return { affectedRows: 1 };
      }
      if (s.startsWith("UPDATE tickets SET status = 'resolved'")) { const t = state.tickets.find((x) => x.id === params[1]); if (t) Object.assign(t, { status: 'resolved', resolved_at: params[0] }); return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'in_progress'")) { const t = state.tickets.find((x) => x.id === params[0]); if (t) t.status = 'in_progress'; return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'closed'")) { const t = state.tickets.find((x) => x.id === params[1]); if (t) Object.assign(t, { status: 'closed', closed_at: params[0] }); return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'reopened'")) { const t = state.tickets.find((x) => x.id === params[1]); if (t) Object.assign(t, { status: 'reopened', reopen_count: params[0], resolved_at: null, scheduled_for: null, scheduled_reminder_sent_at: null }); return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'escalated', reopen_count = ?")) { const t = state.tickets.find((x) => x.id === params[2]); if (t) Object.assign(t, { status: 'escalated', reopen_count: params[0], escalated_at: params[1] }); return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'escalated', escalated_at = ?")) { const t = state.tickets.find((x) => x.id === params[1]); if (t && !t.escalated_at) Object.assign(t, { status: 'escalated', escalated_at: params[0] }); return { affectedRows: 1 }; }
      if (s.startsWith('UPDATE tickets SET rating = ?')) { const t = state.tickets.find((x) => x.id === params[1]); if (t) t.rating = params[0]; return { affectedRows: 1 }; }
      if (s.includes('AND t.scheduled_reminder_sent_at IS NULL')) {
        return state.tickets.filter((t) => t.status === 'scheduled' && t.scheduled_for && new Date(t.scheduled_for) <= params[0] && !t.scheduled_reminder_sent_at).map(joinTicket);
      }
      if (s.startsWith('UPDATE tickets SET scheduled_reminder_sent_at = ?')) {
        const t = state.tickets.find((x) => x.id === params[1]);
        if (t && !t.scheduled_reminder_sent_at) t.scheduled_reminder_sent_at = params[0];
        return { affectedRows: 1 };
      }
      if (s.includes('AND t.reminder_sent_at IS NULL')) return state.tickets.filter((t) => ['assigned', 'in_progress', 'reopened'].includes(t.status) && !t.scheduled_for && new Date(t.due_at) <= params[0] && !t.reminder_sent_at).map(joinTicket);
      if (s.startsWith('UPDATE tickets SET reminder_sent_at = ?')) { const t = state.tickets.find((x) => x.id === params[1]); if (t && !t.reminder_sent_at) t.reminder_sent_at = params[0]; return { affectedRows: 1 }; }
      if (s.includes('AND t.reminder_sent_at <= ? AND t.escalated_at IS NULL')) return state.tickets.filter((t) => ['assigned', 'in_progress', 'reopened'].includes(t.status) && !t.scheduled_for && t.reminder_sent_at && new Date(t.reminder_sent_at) <= params[0] && !t.escalated_at).map(joinTicket);
      if (s.includes("WHERE t.status IN ('scheduled', 'in_progress') AND t.scheduled_for IS NOT NULL")) {
        return state.tickets.filter((t) => ['scheduled', 'in_progress'].includes(t.status) && t.scheduled_for && new Date(t.scheduled_for) <= params[0] && !t.escalated_at).map(joinTicket);
      }
      if (s.includes('AND t.voice_fallback_sent_at IS NULL')) return state.tickets.filter((t) => ['assigned', 'in_progress', 'reopened', 'escalated'].includes(t.status) && t.reminder_sent_at && new Date(t.reminder_sent_at) <= params[0] && !t.voice_fallback_sent_at).map(joinTicket);
      if (s.startsWith('UPDATE tickets SET voice_fallback_sent_at = ?')) { const t = state.tickets.find((x) => x.id === params[1]); if (t && !t.voice_fallback_sent_at) t.voice_fallback_sent_at = params[0]; return { affectedRows: 1 }; }
      if (s.includes('AND t.rating IS NULL AND t.rating_requested_at IS NULL')) return state.tickets.filter((t) => t.status === 'closed' && t.rating === null && !t.rating_requested_at && new Date(t.closed_at || t.resolved_at) <= params[0]).map(joinTicket);
      if (s.startsWith('UPDATE tickets SET rating_requested_at = ?')) { const t = state.tickets.find((x) => x.id === params[1]); if (t && !t.rating_requested_at) t.rating_requested_at = params[0]; return { affectedRows: 1 }; }
      if (s.includes('GROUP BY t.property_id, t.zone, t.category')) {
        const counts = new Map();
        for (const t of state.tickets) {
          const k = `${t.property_id}|${t.zone}|${t.category}`;
          counts.set(k, (counts.get(k) || 0) + 1);
        }
        const out = [];
        for (const [k, cnt] of counts.entries()) {
          if (cnt >= params[1]) {
            const [property_id, zone, category] = k.split('|');
            out.push({ property_id: Number(property_id), zone, category, cnt, admin_label: 'Chief Warden', admin_phone: '+919829000001' });
          }
        }
        return out;
      }
      if (s.startsWith('SELECT id, last_alerted_at FROM repeat_alerts')) return state.repeatAlerts.filter((a) => a.property_id === params[0] && a.zone === params[1] && a.category === params[2]);
      if (s.startsWith('INSERT INTO repeat_alerts')) {
        const ex = state.repeatAlerts.find((a) => a.property_id === params[0] && a.zone === params[1] && a.category === params[2]);
        if (ex) Object.assign(ex, { ticket_count: params[3], last_alerted_at: params[4] });
        else state.repeatAlerts.push({ property_id: params[0], zone: params[1], category: params[2], ticket_count: params[3], last_alerted_at: params[4] });
        return { affectedRows: 1 };
      }
      if (s.startsWith('UPDATE tickets SET missed_visit_count = ?')) {
        const t = state.tickets.find((x) => x.id === params[1]);
        if (t) t.missed_visit_count = params[0];
        return { affectedRows: 1 };
      }
      if (s.includes("WHERE t.status = 'resolved' AND t.confirmation_retry_at IS NOT NULL")) return [];
      if (s.startsWith('UPDATE tickets SET confirmation_retry_at = ?')) return { affectedRows: 1 };
      if (s.includes("FROM kipps_sync_queue WHERE status = 'pending'")) return [];
      throw new Error(`Unhandled mock SQL: ${s}`);
    },
  };
}

function createFakeKipps() {
  const synced = [];
  const calls = [];
  return {
    synced,
    calls,
    async upsertContact(payload) {
      synced.push(payload);
      return { ok: true, contactId: 'k-1', stage: payload.stage };
    },
    async triggerOutboundCall(payload) {
      calls.push(payload);
      return { ok: true, mocked: true, callId: `mc-${calls.length}`, outcome: 'mock_logged' };
    },
  };
}

const cfg = { publicUrl: 'https://fixmate.test', demoMode: true, mockCalls: true, activeChannel: 'voice' };

test('update_ticket enforces technician ownership and sends resident confirmation on resolve', async () => {
  const db = createLifecycleMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });

  const t = await svc.createTicket({ phone: '+919829200001', description: 'fan broken' });

  // Wrong technician (plumbing tech #2) rejected
  const denied = await svc.updateTicket({ phone: '+919829100002', ticketId: t.ticket.id, status: 'in_progress' });
  assert.equal(denied.allowed, false);

  // Resident cannot call update_ticket
  const resDenied = await svc.updateTicket({ phone: '+919829200001', ticketId: t.ticket.id, status: 'resolved' });
  assert.equal(resDenied.allowed, false);

  // Assigned tech updates in_progress then resolved
  const prog = await svc.updateTicket({ phone: '+919829100001', ticketId: t.ticket.id, status: 'in_progress', note: 'aa raha hu' });
  assert.equal(prog.ok, true);
  assert.equal(prog.stage, 'In progress');

  const resolved = await svc.updateTicket({ phone: '+919829100001', ticketId: t.ticket.id, status: 'resolved', note: 'fixed' });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.stage, 'Resolved');
  assert.equal(kipps.synced.at(-1).stage, 'Resolved');
  assert.ok(resolved.resident_prompt.ok);
});

test('confirm_ticket enforces ownership; second reopen escalates with history and rating syncs', async () => {
  const db = createLifecycleMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });

  const t = await svc.createTicket({ phone: '+919829200001', description: 'fan broken' });
  await svc.updateTicket({ phone: '+919829100001', ticketId: t.ticket.id, status: 'resolved' });

  // Other resident rejected
  const wrongResident = await svc.confirmTicket({ phone: '+919829200002', ticketId: t.ticket.id, confirmed: true });
  assert.equal(wrongResident.allowed, false);

  // 1st reopen -> reopened
  const r1 = await svc.confirmTicket({ phone: '+919829200001', ticketId: t.ticket.id, confirmed: false, note: 'Still slow' });
  assert.equal(r1.status, 'reopened');
  assert.equal(r1.reopen_count, 1);
  assert.equal(r1.escalated, false);

  // 2nd reopen -> auto escalated + admin call
  const r2 = await svc.confirmTicket({ phone: '+919829200001', ticketId: t.ticket.id, confirmed: false, note: 'Stopped again' });
  assert.equal(r2.status, 'escalated');
  assert.equal(r2.reopen_count, 2);
  assert.equal(r2.escalated, true);
  assert.equal(r2.stage, 'Escalated');
  assert.ok(r2.escalation_call.ok);

  // Close + rating 5
  const closed = await svc.confirmTicket({ phone: '+919829200001', ticketId: t.ticket.id, confirmed: true, rating: 5 });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.rating, 5);
  assert.equal(closed.stage, 'Closed');
  assert.equal(kipps.synced.at(-1).customFields.last_rating, '5');
});

test('escalate_ticket handles angry caller handoff & ticket escalation', async () => {
  const db = createLifecycleMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });

  const handoff = await svc.escalateTicket({ phone: '+919829200001', reason: 'angry_caller' });
  assert.equal(handoff.ok, true);
  assert.equal(handoff.handoff, true);
  assert.ok(kipps.calls.some((c) => c.phone === '+919829000001'));
});

test('post_call_webhook creates ticket from transcript array and is idempotent on call_id', async () => {
  const db = createLifecycleMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });

  const payload = {
    call_id: 'kipps-room-abc-123',
    caller_number: '+919829200001',
    call_transcript: [
      { role: 'assistant', text: 'Namaste, kya problem hai?' },
      { role: 'user', text: 'corridor mein light nahi hai' },
    ],
  };

  const first = await svc.handlePostCallWebhook(payload);
  assert.equal(first.created, true);
  assert.equal(first.ticket.category, 'electrical');
  assert.equal(first.ticket.priority, 'urgent');
  assert.equal(first.via, 'post_call_webhook');

  // Replaying same call_id must NOT duplicate
  const replay = await svc.handlePostCallWebhook(payload);
  assert.equal(replay.created, false);
  assert.equal(replay.idempotent_replay, true);
  assert.equal(replay.ticket_id, first.ticket.id);
  assert.equal(db.state.tickets.length, 1);
});

test('scheduler runs reminder, escalation, voice fallback, rating, and repeat alerts idempotently', async () => {
  const db = createLifecycleMockDb();
  const kipps = createFakeKipps();
  const ticketService = createTicketService({ db, kipps, cfg });
  const scheduler = createScheduler({ db, kipps, ticketService, cfg });

  const t1 = await ticketService.createTicket({ phone: '+919829200001', description: 'fan broken' });
  const now = Date.now();

  // +2m -> reminder sent once
  const tick1 = await scheduler.runTick(new Date(now + 2 * 60 * 1000 + 1000));
  assert.equal(tick1.stats.reminders, 1);
  const tick1Dup = await scheduler.runTick(new Date(now + 2 * 60 * 1000 + 2000));
  assert.equal(tick1Dup.stats.reminders, 0);

  // +4m -> escalation + voice fallback sent once
  const tick2 = await scheduler.runTick(new Date(now + 4 * 60 * 1000));
  assert.equal(tick2.stats.escalations, 1);
  assert.equal(tick2.stats.voiceFallbacks, 1);
  const tick2Dup = await scheduler.runTick(new Date(now + 4 * 60 * 1000 + 1000));
  assert.equal(tick2Dup.stats.escalations, 0);
  assert.equal(tick2Dup.stats.voiceFallbacks, 0);

  // Close ticket -> rating prompt fires once after 3m (DEMO_MODE)
  await ticketService.confirmTicket({ phone: '+919829200001', ticketId: t1.ticket.id, confirmed: true });
  const tickRating = await scheduler.runTick(new Date(now + 5 * 60 * 1000));
  assert.equal(tickRating.stats.ratingPrompts, 1);
  const tickRatingDup = await scheduler.runTick(new Date(now + 6 * 60 * 1000));
  assert.equal(tickRatingDup.stats.ratingPrompts, 0);

  // Repeat-fault alert: add 2 more electrical tickets in same zone -> alerts ONCE within 7 days
  const t2 = await ticketService.createTicket({ phone: '+919829200001', description: 'tube light out' });
  await ticketService.confirmTicket({ phone: '+919829200001', ticketId: t2.ticket.id, confirmed: true });
  await ticketService.createTicket({ phone: '+919829200001', description: 'switch loose' });

  const tickRepeat1 = await scheduler.runTick(new Date(now + 7 * 60 * 1000));
  assert.equal(tickRepeat1.stats.repeatAlerts, 1);
  // Bug 1a check: exact repeat-fault wording with NO fake "Ticket 0 (urgent)"
  const repeatCall = kipps.calls.at(-1);
  assert.equal(repeatCall.message, 'Repeat fault: 3 electrical tickets in Block A - Floor 2 within 30 days.');
  assert.equal(repeatCall.message.includes('Ticket 0'), false);

  const tickRepeat2 = await scheduler.runTick(new Date(now + 8 * 60 * 1000));
  assert.equal(tickRepeat2.stats.repeatAlerts, 0);
});

test('Kipps Contact stage reflects latest ACTIVE ticket, not whichever closed last (Bug 1b)', async () => {
  const db = createLifecycleMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });

  // Ticket #1 (electrical) and Ticket #2 (plumbing, escalated via safety? no, keep normal then escalate #2)
  const t1 = await svc.createTicket({ phone: '+919829200001', description: 'fan kharab hai' });
  const t2 = await svc.createTicket({ phone: '+919829200001', description: 'bathroom ka nal leak ho raha hai' });
  await svc.escalateTicket({ phone: '+919829200001', ticketId: t2.ticket.id, reason: 'urgent_follow_up' });
  assert.equal(kipps.synced.at(-1).stage, 'Escalated');

  // Close older Ticket #1 while Ticket #2 is STILL active & escalated
  await svc.confirmTicket({ phone: '+919829200001', ticketId: t1.ticket.id, confirmed: true });

  // Contact MUST remain Escalated with Ticket #2's category (plumbing), NOT Closed!
  const lastSync = kipps.synced.at(-1);
  assert.equal(lastSync.stage, 'Escalated');
  assert.equal(lastSync.customFields.last_ticket_id, String(t2.ticket.id));
  assert.equal(lastSync.customFields.category, 'plumbing');

  // Once Ticket #2 is ALSO closed -> Contact drops to Closed
  await svc.confirmTicket({ phone: '+919829200001', ticketId: t2.ticket.id, confirmed: true });
  assert.equal(kipps.synced.at(-1).stage, 'Closed');
  // Stale escalated/category/priority tags MUST be listed in removeTags
  assert.ok(kipps.synced.at(-1).removeTags.includes('escalated'));
  assert.ok(kipps.synced.at(-1).removeTags.includes('electrical'));
  assert.ok(kipps.synced.at(-1).removeTags.includes('plumbing'));
  assert.ok(kipps.synced.at(-1).removeTags.includes('normal'));
  assert.equal(kipps.synced.at(-1).addTags.includes('escalated'), false);
});

test('end-to-end kipps.upsertContact removes escalated and stale category/priority tags when ticket closes', async () => {
  const { createKippsClient } = require('../src/services/kipps');
  const contactStore = {
    id: 'k-1',
    phone_number: '+919829200001',
    first_name: 'Aarav',
    last_name: 'Sharma',
    tags: [
      { name: 'approved-resident' },
      { name: 'electrical' },
      { name: 'urgent' },
      { name: 'escalated' },
      { name: 'stage:escalated' },
    ],
    custom_fields: { stage: 'Escalated' },
  };
  let patchedBody = null;
  const http = {
    async get(url) {
      if (url.endsWith('/custom-fields/')) return { data: [{ id: 'cf-1', name: 'stage' }] };
      return { data: contactStore };
    },
    async patch(_url, body) {
      patchedBody = body;
      return { data: { ...contactStore, ...body } };
    },
  };
  const realKipps = createKippsClient({
    http,
    cfg: { kipps: { baseUrl: 'https://backend.kipps.ai', apiKey: 'fake-key', authPrefix: 'Api-Key', orgId: '' } },
  });

  const db = createLifecycleMockDb();
  const svc = createTicketService({ db, kipps: realKipps, cfg });

  const t = await svc.createTicket({ phone: '+919829200001', description: 'nal leak ho raha hai' });
  // Switching to a new active plumbing/normal ticket drops stale electrical/urgent/escalated
  assert.ok(patchedBody.tags.includes('plumbing'));
  assert.ok(patchedBody.tags.includes('normal'));
  assert.ok(patchedBody.tags.includes('stage:assigned'));
  assert.equal(patchedBody.tags.includes('electrical'), false);
  assert.equal(patchedBody.tags.includes('urgent'), false);
  assert.equal(patchedBody.tags.includes('escalated'), false);

  // Sync current contactStore tags before closing
  contactStore.tags = patchedBody.tags.map((name) => ({ name }));

  // Closing the only active ticket leaves only approved-resident + stage:closed
  await svc.confirmTicket({ phone: '+919829200001', ticketId: t.ticket.id, confirmed: true });
  assert.deepEqual(patchedBody.tags.sort(), ['approved-resident', 'stage:closed']);
  assert.equal(patchedBody.custom_fields.stage, 'Closed');
});

test('scheduling loop: create_ticket omits fake ETA, stores availability, technician schedules, resident notified, scheduler tracks scheduled_for', async () => {
  const db = createLifecycleMockDb();
  const kipps = createFakeKipps();
  const svc = createTicketService({ db, kipps, cfg });
  const scheduler = createScheduler({ db, kipps, ticketService: svc, cfg });

  const created = await svc.createTicket({
    phone: '+919829200001',
    description: 'fan kharab hai',
    availability: 'aaj shaam 5-7 baje',
  });
  assert.equal(created.eta, null);
  assert.equal(created.ticket.availability, 'aaj shaam 5-7 baje');
  assert.equal(created.message.includes('ETA'), false);
  // Tech notification includes availability & asks when he can come
  const techCall = kipps.calls.at(-1);
  assert.match(techCall.message, /aaj shaam 5-7 baje/);
  assert.match(techCall.message, /kab aa sakte hain/);

  // Technician get_context -> next_step = collect_schedule
  const techCtx1 = await svc.getContext('+919829100001');
  assert.equal(techCtx1.next_step, 'collect_schedule');
  assert.equal(techCtx1.open_tickets[0].availability, 'aaj shaam 5-7 baje');

  // Reject past date & >7 days
  const pastRes = await svc.updateTicket({
    phone: '+919829100001',
    ticketId: created.ticket.id,
    status: 'scheduled',
    scheduledFor: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  });
  assert.equal(pastRes.ok, false);
  assert.equal(pastRes.code, 'INVALID_SCHEDULED_FOR');

  const farRes = await svc.updateTicket({
    phone: '+919829100001',
    ticketId: created.ticket.id,
    status: 'scheduled',
    scheduledFor: new Date(Date.now() + 9 * 24 * 60 * 60 * 1000).toISOString(),
  });
  assert.equal(farRes.ok, false);
  assert.equal(farRes.code, 'INVALID_SCHEDULED_FOR');

  // Valid slot: 5 minutes from now
  const slotDate = new Date(Date.now() + 5 * 60 * 1000);
  const schedRes = await svc.updateTicket({
    phone: '+919829100001',
    ticketId: created.ticket.id,
    status: 'scheduled',
    scheduledFor: slotDate.toISOString(),
  });
  assert.equal(schedRes.ok, true);
  assert.equal(schedRes.status, 'scheduled');
  assert.equal(schedRes.stage, 'Scheduled');
  assert.equal(kipps.synced.at(-1).stage, 'Scheduled');
  assert.equal(kipps.synced.at(-1).customFields.scheduled_for, slotDate.toISOString());

  // Resident notified with committed time wording
  const resCall = kipps.calls.at(-1);
  assert.equal(resCall.phone, '+919829200001');
  assert.match(resCall.message, /aapke room par aayenge, kripya room par rahiye/);

  // Technician get_context now shows report_progress
  const techCtx2 = await svc.getContext('+919829100001');
  assert.equal(techCtx2.next_step, 'report_progress');

  // Resident get_context includes status + scheduled_for
  const resCtx = await svc.getContext('+919829200001');
  assert.equal(resCtx.open_tickets[0].status, 'scheduled');
  assert.ok(resCtx.open_tickets[0].scheduled_for);

  // Scheduler pre-visit reminder (1m before in DEMO_MODE) fires once
  const beforeTick = await scheduler.runTick(new Date(slotDate.getTime() - 30 * 1000));
  assert.equal(beforeTick.stats.scheduledReminders, 1);
  assert.equal(beforeTick.stats.escalations, 0);
  const beforeTickDup = await scheduler.runTick(new Date(slotDate.getTime() - 20 * 1000));
  assert.equal(beforeTickDup.stats.scheduledReminders, 0);

  // Missed slot escalation (slot + 1m grace in DEMO_MODE) fires once
  const missedTick = await scheduler.runTick(new Date(slotDate.getTime() + 90 * 1000));
  assert.equal(missedTick.stats.escalations, 1);
  const missedTickDup = await scheduler.runTick(new Date(slotDate.getTime() + 120 * 1000));
  assert.equal(missedTickDup.stats.escalations, 0);
});
