/**
 * FixMate Ticket Engine (Phase 4).
 *
 * Implements:
 *   - getContext(phone): caller access control (admin / technician / approved resident / pending / unknown / rejected / blocked)
 *   - createTicket(...): rule-based classify, de-dup open same-category tickets, workload-based technician assignment,
 *                        due_at computation, safety immediate escalation, repeat-fault tagging,
 *                        Kipps Contact stage (`single_select`) + mirrored `stage:<slug>` tag sync with failure-safe retry queue,
 *                        and technician notification via active channel (honoring MOCK_CALLS=true).
 *   - getTicketStatus({ phone, ticketId }): ownership-checked status lookup.
 */

const { config } = require('../config');
const defaultDb = require('../db');
const defaultKipps = require('./kipps');
const { createKippsSyncService } = require('./kippsSync');
const { getChannel } = require('./channels');
const { normalizePhone } = require('../utils/phone');
const {
  classifyComplaint,
  computeDueAt,
  deriveZone,
  getTimers,
  TICKET_STATUS_TO_STAGE,
} = require('../utils/rules');
const { safeText } = require('../utils/csv');
const { AppError } = require('../middleware/errors');

const ACTIVE_TICKET_STATUSES = ['open', 'assigned', 'in_progress', 'reopened', 'escalated'];

function formatEta(dueAt, demoMode = false) {
  if (!dueAt) return 'immediately';
  const diffMs = Math.max(0, new Date(dueAt).getTime() - Date.now());
  const mins = Math.ceil(diffMs / 60000);
  if (mins <= 0) return 'immediately';
  if (demoMode || mins < 60) return `${mins} minute${mins === 1 ? '' : 's'}`;
  const hours = Math.round(mins / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

function createTicketService({
  db = defaultDb,
  kipps = defaultKipps,
  syncService = null,
  channel = null,
  cfg = config,
} = {}) {
  const kippsSync = syncService || createKippsSyncService({ db, kipps });
  const activeChannel = channel || getChannel(cfg.activeChannel, { kipps, db });
  const voiceFallback = getChannel('voice', { kipps, db });

  async function addTicketEvent(ticketId, eventType, note = null) {
    await db.query(
      'INSERT INTO ticket_events (ticket_id, event_type, note) VALUES (?, ?, ?)',
      [ticketId, String(eventType).slice(0, 60), note ? String(note).slice(0, 1000) : null]
    );
  }

  /**
   * Resolve caller identity & access control before ANY agent tool executes.
   */
  async function getContext(rawPhone) {
    const phone = normalizePhone(rawPhone);
    const registerUrl = `${cfg.publicUrl}/register`;

    if (!phone) {
      return {
        allowed: false,
        role: 'unknown',
        status: 'invalid_phone',
        phone: null,
        message: `Phone number sahi nahi mila. Kripya ${registerUrl} par apna sahi number register kijiye.`,
      };
    }

    // 1. Check active admin user
    const admins = await db.query(
      `SELECT u.id, u.property_id, u.role, u.name, u.phone, p.name AS property_name, p.admin_label
       FROM users u
       JOIN properties p ON p.id = u.property_id
       WHERE u.phone = ? AND u.role = 'admin' AND u.status = 'active'
       LIMIT 1`,
      [phone]
    );
    if (admins.length > 0) {
      const admin = admins[0];
      return {
        allowed: true,
        role: 'admin',
        status: 'active',
        phone,
        user: admin,
        message: `${admin.admin_label || 'Chief Warden'} verified for ${admin.property_name}.`,
      };
    }

    // 2. Check active technician (staff)
    const techs = await db.query(
      `SELECT s.id, s.property_id, s.name, s.phone, s.category, p.name AS property_name
       FROM staff s
       JOIN properties p ON p.id = s.property_id
       WHERE s.phone = ? AND s.active = 1
       LIMIT 1`,
      [phone]
    );
    if (techs.length > 0) {
      const tech = techs[0];
      const assigned = await db.query(
        `SELECT id, location, zone, category, priority, status, due_at
         FROM tickets
         WHERE assigned_to = ? AND status IN ('open', 'assigned', 'in_progress', 'reopened', 'escalated')
         ORDER BY FIELD(priority, 'safety', 'urgent', 'normal'), due_at ASC
         LIMIT 10`,
        [tech.id]
      );
      return {
        allowed: true,
        role: 'technician',
        status: 'active',
        phone,
        technician: tech,
        open_tickets: assigned,
        message: `Technician ${tech.name} verified (${tech.category}). ${assigned.length} active ticket(s).`,
      };
    }

    // 3. Check resident registration status
    const residents = await db.query(
      `SELECT r.id, r.property_id, r.name, r.phone, r.identifier, r.block_or_building,
              r.room_or_flat, r.zone, r.status, r.kipps_contact_id, r.rejection_reason,
              p.name AS property_name, p.type AS property_type, p.admin_label, p.admin_phone
       FROM residents r
       JOIN properties p ON p.id = r.property_id
       WHERE r.phone = ?
       LIMIT 1`,
      [phone]
    );

    if (residents.length === 0) {
      return {
        allowed: false,
        role: 'unknown',
        status: 'unregistered',
        phone,
        message: `Aap FixMate par registered nahi hain. Kripya pehle ${registerUrl} par register kijiye.`,
      };
    }

    const resident = residents[0];
    if (resident.status === 'pending') {
      return {
        allowed: false,
        role: 'resident',
        status: 'pending',
        phone,
        message: 'Aapka registration abhi approve nahi hua, warden ke approval ka wait kijiye.',
      };
    }
    if (resident.status === 'rejected' || resident.status === 'blocked') {
      return {
        allowed: false,
        role: 'resident',
        status: resident.status,
        phone,
        message: `Aapka registration ${resident.status} hai. Kripya ${registerUrl} ya ${resident.admin_label || 'Chief Warden'} se sampark kijiye.`,
      };
    }

    const openTickets = await db.query(
      `SELECT t.id, t.category, t.priority, t.status, t.location, t.due_at, s.name AS technician_name
       FROM tickets t
       LEFT JOIN staff s ON s.id = t.assigned_to
       WHERE t.resident_id = ? AND t.status IN ('open', 'assigned', 'in_progress', 'reopened', 'escalated')
       ORDER BY t.created_at DESC
       LIMIT 5`,
      [resident.id]
    );

    return {
      allowed: true,
      role: 'resident',
      status: 'approved',
      phone,
      resident,
      open_tickets: openTickets,
      message: `${resident.name} verified (${resident.block_or_building}, ${resident.room_or_flat}).`,
    };
  }

  /**
   * Pick least-loaded active technician matching category in the property.
   * Falls back to 'other' category if none exist in the exact category.
   */
  async function pickTechnician(propertyId, category) {
    const candidates = await db.query(
      `SELECT s.id, s.name, s.phone, s.category,
              COUNT(t.id) AS active_count
       FROM staff s
       LEFT JOIN tickets t
         ON t.assigned_to = s.id
         AND t.status IN ('open', 'assigned', 'in_progress', 'reopened', 'escalated')
       WHERE s.property_id = ? AND s.active = 1 AND s.category = ?
       GROUP BY s.id, s.name, s.phone, s.category
       ORDER BY active_count ASC, s.id ASC
       LIMIT 1`,
      [propertyId, category]
    );
    if (candidates.length > 0) return candidates[0];

    if (category !== 'other') {
      const fallback = await db.query(
        `SELECT s.id, s.name, s.phone, s.category,
                COUNT(t.id) AS active_count
         FROM staff s
         LEFT JOIN tickets t
           ON t.assigned_to = s.id
           AND t.status IN ('open', 'assigned', 'in_progress', 'reopened', 'escalated')
         WHERE s.property_id = ? AND s.active = 1 AND s.category = 'other'
         GROUP BY s.id, s.name, s.phone, s.category
         ORDER BY active_count ASC, s.id ASC
         LIMIT 1`,
        [propertyId]
      );
      if (fallback.length > 0) return fallback[0];
    }

    return null;
  }

  /**
   * De-duplication: return existing open ticket for same resident + same category.
   */
  async function findDuplicateOpenTicket(residentId, category) {
    const rows = await db.query(
      `SELECT t.id, t.category, t.priority, t.status, t.location, t.zone, t.due_at,
              t.assigned_to, s.name AS technician_name
       FROM tickets t
       LEFT JOIN staff s ON s.id = t.assigned_to
       WHERE t.resident_id = ? AND t.category = ?
         AND t.status IN ('open', 'assigned', 'in_progress', 'reopened', 'escalated')
       ORDER BY t.created_at DESC
       LIMIT 1`,
      [residentId, category]
    );
    return rows[0] || null;
  }

  /**
   * Check repeat-fault threshold (default: 3+ tickets same property + zone + category within 30 days).
   */
  async function checkRepeatFault(propertyId, zone, category) {
    const timers = getTimers(cfg.demoMode);
    const since = new Date(Date.now() - timers.repeatFaultWindowDays * 24 * 60 * 60 * 1000);
    const rows = await db.query(
      `SELECT COUNT(*) AS cnt
       FROM tickets
       WHERE property_id = ? AND zone = ? AND category = ? AND created_at >= ?`,
      [propertyId, zone, category, since]
    );
    const count = Number(rows[0]?.cnt || 0);
    return { isRepeat: count >= timers.repeatFaultThreshold, count };
  }

  /**
   * Create a ticket from an approved resident call/message.
   */
  async function createTicket({
    phone,
    description,
    category = null,
    priority = null,
    location = null,
    zone = null,
    channel: ticketChannel = null,
    callId = null,
  }) {
    const ctx = await getContext(phone);
    if (!ctx.allowed || ctx.role !== 'resident') {
      return {
        ok: false,
        allowed: ctx.allowed,
        role: ctx.role,
        status: ctx.status,
        created: false,
        message: ctx.allowed
          ? 'Only approved residents can raise new maintenance complaints.'
          : ctx.message,
      };
    }

    const cleanDescription = safeText(description, 1000);
    if (!cleanDescription) {
      throw new AppError(400, 'Complaint description is required', 'MISSING_DESCRIPTION');
    }

    const resident = ctx.resident;
    const classified = classifyComplaint(cleanDescription, category, priority);
    const resolvedChannel = ['voice', 'whatsapp', 'web'].includes(ticketChannel)
      ? ticketChannel
      : (cfg.activeChannel === 'whatsapp' ? 'whatsapp' : 'voice');

    // 1. De-dup check
    const existing = await findDuplicateOpenTicket(resident.id, classified.category);
    if (existing) {
      await addTicketEvent(
        existing.id,
        'duplicate_prevented',
        `Duplicate complaint prevented for ${resident.phone}: ${cleanDescription.slice(0, 120)}`
      );
      const eta = formatEta(existing.due_at, cfg.demoMode);
      return {
        ok: true,
        allowed: true,
        created: false,
        duplicate: true,
        ticket: existing,
        eta,
        message: `Aapki ${classified.category} complaint pehle se Ticket #${existing.id} par open hai (status: ${existing.status}). ETA lagbhag ${eta}.`,
      };
    }

    // 2. Assign technician & compute due_at
    const technician = await pickTechnician(resident.property_id, classified.category);
    const now = new Date();
    const dueAt = computeDueAt(classified.priority, cfg.demoMode, now);
    const isSafety = classified.priority === 'safety';

    const status = isSafety ? 'escalated' : (technician ? 'assigned' : 'open');
    const stage = TICKET_STATUS_TO_STAGE[status] || 'New complaint';
    const ticketLocation = safeText(location, 120) || `${resident.block_or_building}, Room ${resident.room_or_flat}`;
    const ticketZone = safeText(zone, 80) || resident.zone || deriveZone(resident.block_or_building, resident.room_or_flat);

    // 3. Persist ticket FIRST in MySQL (never lose a complaint even if Kipps is down)
    const insertRes = await db.query(
      `INSERT INTO tickets
        (property_id, resident_id, location, zone, category, priority, description, channel, status, assigned_to, due_at, escalated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        resident.property_id,
        resident.id,
        ticketLocation,
        ticketZone,
        classified.category,
        classified.priority,
        cleanDescription,
        resolvedChannel,
        status,
        technician ? technician.id : null,
        dueAt,
        isSafety ? now : null,
      ]
    );
    const ticketId = insertRes.insertId;

    // 4. Write ticket_events history
    await addTicketEvent(
      ticketId,
      'created',
      `Created via ${resolvedChannel} (${classified.category}, ${classified.priority}): ${cleanDescription.slice(0, 200)}`
    );
    if (technician) {
      await addTicketEvent(ticketId, 'assigned', `Assigned to ${technician.name} (${technician.category})`);
    }
    if (isSafety) {
      await addTicketEvent(ticketId, 'escalated', `Immediate safety escalation to ${resident.admin_label || 'Chief Warden'}`);
    }
    if (callId) {
      await db.query(
        'INSERT INTO call_logs (ticket_id, phone, direction, kipps_call_id, outcome) VALUES (?, ?, ?, ?, ?)',
        [ticketId, resident.phone, 'inbound', String(callId).slice(0, 120), 'received']
      );
    }

    // 5. Repeat-fault check
    const repeat = await checkRepeatFault(resident.property_id, ticketZone, classified.category);
    if (repeat.isRepeat) {
      await addTicketEvent(
        ticketId,
        'repeat_fault_detected',
        `Repeat fault: ${repeat.count} ${classified.category} tickets in ${ticketZone} within window`
      );
    }

    // 6. SAVE automation: sync Kipps Contact (stage single_select + mirrored stage:<slug> tag + failure-safe retry)
    const addTags = [classified.category, classified.priority, 'approved-resident'];
    if (repeat.isRepeat) addTags.push('repeat-zone');

    const syncRes = await kippsSync.syncContactSafe({
      entityType: 'ticket',
      entityId: ticketId,
      phone: resident.phone,
      name: resident.name,
      upsertPayload: {
        existingContactId: resident.kipps_contact_id,
        stage,
        addTags,
        customFields: {
          role: 'resident',
          property: resident.property_name,
          block: resident.block_or_building,
          room: resident.room_or_flat,
          zone: ticketZone,
          identifier: resident.identifier,
          last_ticket_id: String(ticketId),
          category: classified.category,
          priority: classified.priority,
        },
        source: resolvedChannel === 'whatsapp' ? 'WHATSAPP' : 'VOICE_CALL',
      },
    });

    if (syncRes.contactId && syncRes.contactId !== resident.kipps_contact_id) {
      await db.query(
        'UPDATE residents SET kipps_contact_id = ?, kipps_sync_status = ? WHERE id = ?',
        [syncRes.contactId, syncRes.syncStatus, resident.id]
      );
    }
    if (!syncRes.ok && !syncRes.skipped) {
      await addTicketEvent(
        ticketId,
        'kipps_sync_queued',
        `Kipps sync failed (${syncRes.error || 'unknown'}); queued for retry`
      );
    }

    // 7. Notify technician (and admin immediately for safety tickets)
    const ticketRecord = {
      id: ticketId,
      property_id: resident.property_id,
      resident_id: resident.id,
      location: ticketLocation,
      zone: ticketZone,
      category: classified.category,
      priority: classified.priority,
      description: cleanDescription,
      channel: resolvedChannel,
      status,
      assigned_to: technician ? technician.id : null,
      due_at: dueAt,
    };

    let techNotification = null;
    if (technician) {
      techNotification = await activeChannel.notifyTechnicianAssigned({
        ticket: ticketRecord,
        technician,
        resident,
      });
      await addTicketEvent(
        ticketId,
        'technician_notified',
        `Notified ${technician.name} via ${activeChannel.name} (${techNotification.outcome})`
      );
    }

    let safetyCall = null;
    if (isSafety && resident.admin_phone) {
      safetyCall = await voiceFallback.notifyEscalation({
        ticket: ticketRecord,
        adminPhone: resident.admin_phone,
        adminLabel: resident.admin_label || 'Chief Warden',
        summary: `Safety issue: ${cleanDescription.slice(0, 140)}`,
      });
      await addTicketEvent(
        ticketId,
        'admin_voice_alert',
        `Safety voice alert to ${resident.admin_label || 'Chief Warden'} (${safetyCall.outcome})`
      );
    }

    const eta = formatEta(dueAt, cfg.demoMode);
    const spokenMessage = isSafety
      ? `Emergency Ticket #${ticketId} darj ho gaya hai. ${resident.admin_label || 'Chief Warden'} ko turant alert aur call bhej diya gaya hai. Kripya door rahein.`
      : technician
        ? `Ticket #${ticketId} ban gaya hai (${classified.category}, ${classified.priority}). Technician ${technician.name} ko assign kiya hai. ETA lagbhag ${eta}.`
        : `Ticket #${ticketId} ban gaya hai (${classified.category}, ${classified.priority}). Abhi technician assign ho raha hai. ETA lagbhag ${eta}.`;

    return {
      ok: true,
      allowed: true,
      created: true,
      duplicate: false,
      ticket: ticketRecord,
      technician: technician ? { id: technician.id, name: technician.name, category: technician.category } : null,
      eta,
      repeat_fault: repeat.isRepeat,
      escalated_immediately: isSafety,
      kipps_sync: syncRes,
      notifications: {
        technician: techNotification,
        safety_admin_call: safetyCall,
      },
      message: spokenMessage,
    };
  }

  /**
   * Ownership-checked ticket status lookup for resident/technician/admin.
   */
  async function getTicketStatus({ phone, ticketId = null }) {
    const ctx = await getContext(phone);
    if (!ctx.allowed) {
      return { ok: false, allowed: false, message: ctx.message };
    }

    if (ticketId) {
      const id = Number(ticketId);
      if (!Number.isInteger(id) || id <= 0) {
        return { ok: false, allowed: true, message: 'Ticket number sahi nahi hai.' };
      }
      const rows = await db.query(
        `SELECT t.*, r.name AS resident_name, r.phone AS resident_phone, s.name AS technician_name
         FROM tickets t
         JOIN residents r ON r.id = t.resident_id
         LEFT JOIN staff s ON s.id = t.assigned_to
         WHERE t.id = ?
         LIMIT 1`,
        [id]
      );
      if (!rows.length) {
        return { ok: false, allowed: true, message: `Ticket #${id} nahi mila.` };
      }
      const ticket = rows[0];
      // Strict ownership check
      if (ctx.role === 'resident' && ticket.resident_id !== ctx.resident.id) {
        return { ok: false, allowed: false, message: 'Yeh ticket aapka nahi hai.' };
      }
      if (ctx.role === 'technician' && ticket.assigned_to !== ctx.technician.id) {
        return { ok: false, allowed: false, message: 'Yeh ticket aapko assigned nahi hai.' };
      }
      const eta = formatEta(ticket.due_at, cfg.demoMode);
      return {
        ok: true,
        allowed: true,
        ticket: {
          id: ticket.id,
          category: ticket.category,
          priority: ticket.priority,
          status: ticket.status,
          location: ticket.location,
          technician_name: ticket.technician_name,
          due_at: ticket.due_at,
          eta,
        },
        message: `Ticket #${ticket.id} (${ticket.category}) ka status '${ticket.status}' hai. ${ticket.technician_name ? `Technician: ${ticket.technician_name}. ` : ''}ETA: ${eta}.`,
      };
    }

    // No ticketId -> return caller's open tickets summary
    const list = ctx.open_tickets || [];
    if (!list.length) {
      return { ok: true, allowed: true, tickets: [], message: 'Abhi aapka koi open ticket nahi hai.' };
    }
    const latest = list[0];
    return {
      ok: true,
      allowed: true,
      tickets: list,
      message: `Aapke ${list.length} open ticket hain. Sabse naya Ticket #${latest.id} (${latest.category}, status: ${latest.status}).`,
    };
  }

  return {
    getContext,
    createTicket,
    getTicketStatus,
    pickTechnician,
    findDuplicateOpenTicket,
    checkRepeatFault,
    addTicketEvent,
    ACTIVE_TICKET_STATUSES,
  };
}

module.exports = { createTicketService, ...createTicketService(), ACTIVE_TICKET_STATUSES, formatEta };
