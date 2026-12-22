#!/usr/bin/env node
/**
 * FixMate End-to-End Demo Walkthrough (DEMO_MODE=true, MOCK_CALLS=true)
 *
 * Runs the complete story in-memory (no MySQL or real Kipps key required) so judges
 * and builders can see every automation step, Contact stage change, tag, and follow-up:
 *   1. Student registers on /register -> verified against official roster -> Chief Warden approves (SAVE -> Contact stage Registered)
 *   2. Student calls in Hinglish ("room 214 ka fan kharab hai") -> Ticket created, tech assigned, ETA spoken (ACTION -> stage Assigned)
 *   3. Technician ignores ticket -> DEMO_MODE timer fires Reminder -> Grace expires -> Escalation with history -> Voice fallback call
 *   4. Technician marks resolved -> Resident says "nahi hua" -> Reopen #1 -> Reopen #2 -> Escalates automatically!
 *   5. Fixed -> Resident confirms "haan" -> Closed -> Next-day rating prompt (DEMO: 3m) -> Resident rates 5/5
 *   6. Repeat-fault detection: 3rd electrical ticket in Block A - Floor 2 tags `repeat-zone` & alerts Chief Warden (once per 7d)
 */

const { createRegistrationService } = require('../src/services/registration');
const { createTicketService } = require('../src/services/tickets');
const { createKippsSyncService } = require('../src/services/kippsSync');
const { createScheduler } = require('../src/services/scheduler');
const { hashGuardianPhone } = require('../src/utils/phone');
const { stageToTag } = require('../src/utils/rules');

function createDemoDb() {
  const activeSet = new Set(['open', 'assigned', 'in_progress', 'reopened', 'escalated']);
  const state = {
    properties: [
      { id: 1, name: 'MBM Boys Hostel, Jodhpur', type: 'hostel', admin_label: 'Chief Warden', admin_phone: '+919829000001' },
    ],
    users: [
      { id: 1, property_id: 1, role: 'admin', name: 'Chief Warden', phone: '+919829000001', status: 'active' },
    ],
    roster: [
      { id: 1, property_id: 1, identifier: 'MBM2024CS001', name: 'Aarav Sharma', block_or_building: 'Block A', room_or_flat: '214', zone: 'Block A - Floor 2', department_or_year: 'CSE - 2nd Year' },
    ],
    guardianHashes: new Set([hashGuardianPhone('+919829990001', 'demo-salt')]),
    staff: [
      { id: 1, property_id: 1, name: 'Ramesh Kumar', phone: '+919829100001', category: 'electrical', active: 1 },
    ],
    residents: [],
    tickets: [],
    ticketEvents: [],
    callLogs: [],
    auditLog: [],
    syncQueue: [],
    repeatAlerts: [],
    nextResidentId: 1,
    nextTicketId: 1,
    nextQueueId: 1,
    nextAlertId: 1,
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
      if (s.startsWith('SELECT id, name, type, admin_label, admin_phone FROM properties')) return state.properties.filter((p) => p.id === params[0]);
      if (s.includes('FROM roster WHERE property_id = ? AND UPPER(identifier) = ?')) return state.roster.filter((r) => r.property_id === params[0] && r.identifier.toUpperCase() === params[1]);
      if (s.startsWith('SELECT id FROM guardian_phone_hashes')) return state.guardianHashes.has(params[1]) ? [{ id: 1 }] : [];
      if (s.startsWith('SELECT id, status FROM residents WHERE phone = ?')) return state.residents.filter((r) => r.phone === params[0]);
      if (s.startsWith('INSERT INTO residents')) {
        const row = {
          id: state.nextResidentId++, property_id: params[0], name: params[1], phone: params[2],
          email: params[3], identifier: params[4], block_or_building: params[5], room_or_flat: params[6],
          zone: params[7], status: 'pending', roster_match: params[8], rejection_reason: null,
          kipps_contact_id: null, kipps_sync_status: null,
        };
        state.residents.push(row);
        return { insertId: row.id };
      }
      if (s.includes('FROM residents r JOIN properties p ON p.id = r.property_id WHERE r.id = ?')) {
        const r = state.residents.find((x) => x.id === params[0]);
        return r ? [{ ...r, property_name: state.properties[0].name, property_type: 'hostel', admin_label: 'Chief Warden' }] : [];
      }
      if (s.startsWith('UPDATE residents SET name = ?, email = ?')) {
        const r = state.residents.find((x) => x.id === params[7]);
        if (r) Object.assign(r, { name: params[0], email: params[1], identifier: params[2], block_or_building: params[3], room_or_flat: params[4], zone: params[5], status: 'approved', approved_by: params[6] });
        return { affectedRows: 1 };
      }
      if (s.startsWith('UPDATE residents SET kipps_contact_id = ?, kipps_sync_status = ? WHERE id = ?')) {
        const r = state.residents.find((x) => x.id === params[2]);
        if (r) Object.assign(r, { kipps_contact_id: params[0], kipps_sync_status: params[1] });
        return { affectedRows: 1 };
      }
      if (s.includes("FROM users u JOIN properties p") && s.includes("u.role = 'admin'")) return state.users.filter((u) => u.phone === params[0]).map((u) => ({ ...u, property_name: state.properties[0].name, admin_label: 'Chief Warden' }));
      if (s.includes('FROM staff s JOIN properties p') && s.includes('WHERE s.phone = ?')) return state.staff.filter((x) => x.phone === params[0]).map((x) => ({ ...x, property_name: state.properties[0].name }));
      if (s.includes('FROM residents r JOIN properties p') && s.includes('WHERE r.phone = ?')) return state.residents.filter((r) => r.phone === params[0]).map((r) => ({ ...r, property_name: state.properties[0].name, property_type: 'hostel', admin_label: 'Chief Warden', admin_phone: '+919829000001' }));
      if (s.includes('FROM tickets t LEFT JOIN residents r ON r.id = t.resident_id WHERE t.assigned_to = ?')) return state.tickets.filter((t) => t.assigned_to === params[0] && activeSet.has(t.status)).map(joinTicket);
      if (s.includes('FROM tickets WHERE resident_id = ? AND status IN')) {
        return state.tickets.filter((t) => t.resident_id === params[0] && activeSet.has(t.status)).sort((a, b) => b.id - a.id).slice(0, 1);
      }
      if (s.includes("FROM tickets WHERE resident_id = ? AND status = 'closed'")) {
        return state.tickets.filter((t) => t.resident_id === params[0] && t.status === 'closed').sort((a, b) => b.id - a.id).slice(0, 1);
      }
      if (s.includes('FROM tickets t LEFT JOIN staff s') && s.includes('WHERE t.resident_id = ? AND t.category = ?')) return state.tickets.filter((t) => t.resident_id === params[0] && t.category === params[1] && activeSet.has(t.status));
      if (s.includes('FROM tickets t LEFT JOIN staff s') && s.includes('WHERE t.resident_id = ?')) return state.tickets.filter((t) => t.resident_id === params[0] && activeSet.has(t.status));
      if (s.includes('FROM staff s LEFT JOIN tickets t') && s.includes('AND s.category = ?')) return state.staff.filter((x) => x.category === params[1]).map((x) => ({ ...x, active_count: 0 }));
      if (s.startsWith('SELECT COUNT(*) AS cnt FROM tickets WHERE property_id = ? AND zone = ? AND category = ?')) {
        return [{ cnt: state.tickets.filter((t) => t.property_id === params[0] && t.zone === params[1] && t.category === params[2]).length }];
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
      if (s.startsWith('INSERT INTO audit_log')) { state.auditLog.push({ actorId: params[0], action: params[1], target: params[2] }); return { insertId: state.auditLog.length }; }
      if (s.startsWith('SELECT event_type, note, created_at FROM ticket_events WHERE ticket_id = ?')) return state.ticketEvents.filter((e) => e.ticket_id === params[0]);
      if (s.includes('FROM tickets t JOIN residents r ON r.id = t.resident_id JOIN properties p ON p.id = t.property_id LEFT JOIN staff s ON s.id = t.assigned_to WHERE t.id = ?')) {
        const t = state.tickets.find((x) => x.id === params[0]);
        return t ? [joinTicket(t)] : [];
      }
      if (s.startsWith("UPDATE tickets SET status = 'resolved'")) { const t = state.tickets.find((x) => x.id === params[1]); if (t) Object.assign(t, { status: 'resolved', resolved_at: params[0] }); return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'in_progress'")) { const t = state.tickets.find((x) => x.id === params[0]); if (t) t.status = 'in_progress'; return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'closed'")) { const t = state.tickets.find((x) => x.id === params[1]); if (t) Object.assign(t, { status: 'closed', closed_at: params[0] }); return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'reopened'")) { const t = state.tickets.find((x) => x.id === params[1]); if (t) Object.assign(t, { status: 'reopened', reopen_count: params[0], resolved_at: null, scheduled_for: null, scheduled_reminder_sent_at: null }); return { affectedRows: 1 }; }
      if (s.startsWith("UPDATE tickets SET status = 'escalated', reopen_count = ?")) { const t = state.tickets.find((x) => x.id === params[2]); if (t) Object.assign(t, { status: 'escalated', reopen_count: params[0], escalated_at: params[1] }); return { affectedRows: 1 }; }
      if (s.startsWith('UPDATE tickets SET rating = ?')) { const t = state.tickets.find((x) => x.id === params[1]); if (t) t.rating = params[0]; return { affectedRows: 1 }; }
      if (s.includes('AND t.scheduled_reminder_sent_at IS NULL')) return [];
      if (s.includes("WHERE t.status IN ('scheduled', 'in_progress') AND t.scheduled_for IS NOT NULL")) return [];
      if (s.includes("AND t.reminder_sent_at IS NULL")) {
        return state.tickets.filter((t) => ['assigned', 'in_progress', 'reopened'].includes(t.status) && !t.scheduled_for && new Date(t.due_at) <= params[0] && !t.reminder_sent_at).map(joinTicket);
      }
      if (s.startsWith('UPDATE tickets SET reminder_sent_at = ?')) { const t = state.tickets.find((x) => x.id === params[1]); if (t && !t.reminder_sent_at) t.reminder_sent_at = params[0]; return { affectedRows: 1 }; }
      if (s.includes("AND t.reminder_sent_at <= ? AND t.escalated_at IS NULL")) {
        return state.tickets.filter((t) => ['assigned', 'in_progress', 'reopened'].includes(t.status) && t.reminder_sent_at && new Date(t.reminder_sent_at) <= params[0] && !t.escalated_at).map(joinTicket);
      }
      if (s.startsWith("UPDATE tickets SET status = 'escalated', escalated_at = ?")) { const t = state.tickets.find((x) => x.id === params[1]); if (t && !t.escalated_at) Object.assign(t, { status: 'escalated', escalated_at: params[0] }); return { affectedRows: 1 }; }
      if (s.includes("AND t.voice_fallback_sent_at IS NULL")) {
        return state.tickets.filter((t) => ['assigned', 'in_progress', 'reopened', 'escalated'].includes(t.status) && t.reminder_sent_at && new Date(t.reminder_sent_at) <= params[0] && !t.voice_fallback_sent_at).map(joinTicket);
      }
      if (s.startsWith('UPDATE tickets SET voice_fallback_sent_at = ?')) { const t = state.tickets.find((x) => x.id === params[1]); if (t && !t.voice_fallback_sent_at) t.voice_fallback_sent_at = params[0]; return { affectedRows: 1 }; }
      if (s.includes("AND t.rating IS NULL AND t.rating_requested_at IS NULL")) {
        return state.tickets.filter((t) => t.status === 'closed' && t.rating === null && !t.rating_requested_at && new Date(t.closed_at || t.resolved_at) <= params[0]).map(joinTicket);
      }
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
      if (s.startsWith('SELECT id, last_alerted_at FROM repeat_alerts')) {
        return state.repeatAlerts.filter((a) => a.property_id === params[0] && a.zone === params[1] && a.category === params[2]);
      }
      if (s.startsWith('INSERT INTO repeat_alerts')) {
        const existing = state.repeatAlerts.find((a) => a.property_id === params[0] && a.zone === params[1] && a.category === params[2]);
        if (existing) Object.assign(existing, { ticket_count: params[3], last_alerted_at: params[4] });
        else state.repeatAlerts.push({ id: state.nextAlertId++, property_id: params[0], zone: params[1], category: params[2], ticket_count: params[3], last_alerted_at: params[4] });
        return { affectedRows: 1 };
      }
      if (s.includes("FROM kipps_sync_queue WHERE status = 'pending'")) return [];
      throw new Error(`Unhandled demo SQL: ${s}`);
    },
  };
}

function createDemoKipps() {
  const contacts = new Map();
  return {
    contacts,
    async upsertContact({ phone, name, stage, addTags = [], customFields = {} }) {
      const id = contacts.get(phone)?.id || `kipps-demo-${contacts.size + 1}`;
      const record = {
        id,
        phone,
        name,
        stage,
        stageTag: stage ? stageToTag(stage) : null,
        tags: [...new Set([...addTags, stage ? stageToTag(stage) : null].filter(Boolean))],
        customFields: { ...customFields, ...(stage ? { stage } : {}) },
      };
      contacts.set(phone, record);
      console.log(`  [KIPPS SYNC] ${name} | stage="${stage}" | tags=${JSON.stringify(record.tags)}`);
      return { ok: true, contactId: id, stage, stageTag: record.stageTag };
    },
    async triggerOutboundCall({ phone, message }) {
      const callId = `mock-demo-${Date.now().toString().slice(-5)}`;
      console.log(`  [MOCK_CALL] -> ${phone}: "${message}"`);
      return { ok: true, mocked: true, callId, outcome: 'mock_logged' };
    },
  };
}

async function runDemo() {
  const cfg = {
    publicUrl: 'http://localhost:3000',
    demoMode: true,
    mockCalls: true,
    activeChannel: 'voice',
    security: { guardianHashSalt: 'demo-salt', csvMaxBytes: 2 * 1024 * 1024, csvMaxRows: 5000 },
  };
  const db = createDemoDb();
  const kipps = createDemoKipps();
  const syncService = createKippsSyncService({ db, kipps });
  const regSvc = createRegistrationService({ db, kipps, cfg });
  const ticketSvc = createTicketService({ db, kipps, syncService, cfg });
  const scheduler = createScheduler({ db, kipps, syncService, ticketService: ticketSvc, cfg });

  console.log('===============================================================');
  console.log('  FixMate DEMO Walkthrough (DEMO_MODE=true, MOCK_CALLS=true)');
  console.log('===============================================================\n');

  console.log('1) Resident registers on /register (verified against official roster)');
  const reg = await regSvc.registerResident({ property_id: 1, identifier: 'MBM2024CS001', phone: '9829200001' });
  console.log(`   -> Registered id=${reg.id}, roster_match=${reg.roster_match}, status=${reg.status}`);

  console.log('\n   Chief Warden approves resident (SAVE -> Kipps Contact created)');
  const appr = await regSvc.approveResident(reg.id, { actorId: 1, sendConfirmation: true });
  console.log(`   -> Approved! kipps_contact_id=${appr.kipps_contact_id}, sync=${appr.kipps_sync_status}`);

  console.log('\n2) Student calls in Hinglish: "room 214 ka fan kharab hai"');
  const created = await ticketSvc.createTicket({ phone: '+919829200001', description: 'room 214 ka fan kharab hai' });
  console.log(`   -> ${created.message}`);

  console.log('\n3) Technician ignores ticket -> Scheduler ticks in DEMO_MODE');
  const tPlus2m = new Date(Date.now() + 2 * 60 * 1000 + 1000);
  const tick1 = await scheduler.runTick(tPlus2m);
  console.log('   -> Tick @ +2m (Reminder):', JSON.stringify(tick1.stats));

  const tPlus4m = new Date(Date.now() + 4 * 60 * 1000);
  const tick2 = await scheduler.runTick(tPlus4m);
  console.log('   -> Tick @ +4m (Escalation + Voice fallback):', JSON.stringify(tick2.stats));

  const tick2Repeat = await scheduler.runTick(tPlus4m);
  console.log('   -> Re-tick @ +4m (Idempotency check — all 0):', JSON.stringify(tick2Repeat.stats));

  console.log('\n4) Technician resolves -> Resident says "nahi hua" twice (2nd reopen escalates!)');
  await ticketSvc.updateTicket({ phone: '+919829100001', ticketId: created.ticket.id, status: 'resolved', note: 'Checked regulator' });
  const reopen1 = await ticketSvc.confirmTicket({ phone: '+919829200001', ticketId: created.ticket.id, confirmed: false, note: 'Still wobbling' });
  console.log(`   -> Reopen #1: status=${reopen1.status}, reopen_count=${reopen1.reopen_count}`);
  const reopen2 = await ticketSvc.confirmTicket({ phone: '+919829200001', ticketId: created.ticket.id, confirmed: false, note: 'Fan stopped again' });
  console.log(`   -> Reopen #2: status=${reopen2.status}, escalated=${reopen2.escalated}`);

  console.log('\n5) Fixed -> Resident confirms "haan" -> Next-day rating prompt (DEMO: 3m) -> 5/5');
  await ticketSvc.updateTicket({ phone: '+919829100001', ticketId: created.ticket.id, status: 'resolved', note: 'Replaced capacitor' });
  const closed = await ticketSvc.confirmTicket({ phone: '+919829200001', ticketId: created.ticket.id, confirmed: true });
  console.log(`   -> Closed: status=${closed.status}`);
  const tPlusRating = new Date(Date.now() + 4 * 60 * 1000);
  const tickRating = await scheduler.runTick(tPlusRating);
  console.log('   -> Rating prompt tick:', JSON.stringify(tickRating.stats));
  const rated = await ticketSvc.confirmTicket({ phone: '+919829200001', ticketId: created.ticket.id, rating: 5 });
  console.log(`   -> Rated: ${rated.rating}/5 (${rated.message})`);

  console.log('\n6) Repeat-fault detection (3rd electrical ticket in Block A - Floor 2)');
  const t2 = await ticketSvc.createTicket({ phone: '+919829200001', description: 'tube light flickering' });
  await ticketSvc.confirmTicket({ phone: '+919829200001', ticketId: t2.ticket.id, confirmed: true });
  const t3 = await ticketSvc.createTicket({ phone: '+919829200001', description: 'switch board loose' });
  console.log(`   -> Ticket #${t3.ticket.id} repeat_fault=${t3.repeat_fault}`);
  const tickRepeat = await scheduler.runTick(new Date(Date.now() + 5 * 60 * 1000));
  console.log('   -> Repeat alert tick (alerts once per 7 days):', JSON.stringify(tickRepeat.stats));

  console.log('\n===============================================================');
  console.log(`  DEMO COMPLETE | Tickets=${db.state.tickets.length} | Events=${db.state.ticketEvents.length} | CallLogs=${db.state.callLogs.length}`);
  console.log('===============================================================');
}

runDemo().catch((err) => {
  console.error('Demo failed:', err);
  process.exit(1);
});
