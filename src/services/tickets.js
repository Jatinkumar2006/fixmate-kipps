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
const { normalizePhone, hashGuardianPhone, maskPhone } = require('../utils/phone');
const { insertCallLog } = require('../utils/callLogs');
const { writeAuditLog } = require('./audit');
const {
  CATEGORIES,
  PRIORITIES,
  classifyComplaint,
  computeDueAt,
  validateScheduledFor,
  formatIstSlot,
  deriveZone,
  getTimers,
  TICKET_STATUS_TO_STAGE,
} = require('../utils/rules');

const MANAGED_TICKET_TAGS = Object.freeze([...CATEGORIES, ...PRIORITIES, 'escalated']);
const { safeText } = require('../utils/csv');
const { AppError } = require('../middleware/errors');

const ACTIVE_TICKET_STATUSES = ['open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated'];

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
  const activeChannel = channel || getChannel(cfg.activeChannel, { kipps, db, cfg });
  const voiceFallback = getChannel('voice', { kipps, db, cfg });

  async function addTicketEvent(ticketId, eventType, note = null) {
    await db.query(
      'INSERT INTO ticket_events (ticket_id, event_type, note) VALUES (?, ?, ?)',
      [ticketId, String(eventType).slice(0, 60), note ? String(note).slice(0, 1000) : null]
    );
  }

  /**
   * Resolve caller identity & access control before ANY agent tool executes.
   * Demo-only fallback: when phone is empty/"Unknown" and ALLOW_IDENTIFIER_FALLBACK=true,
   * allows looking up an APPROVED resident by official `identifier` (roll no / flat no / emp ID)
   * and returns the resident's normalized phone for subsequent tool calls.
   */
  async function getContext(rawPhone, { identifier = null } = {}) {
    const rawStr = rawPhone === null || rawPhone === undefined ? '' : String(rawPhone).trim();
    const isUnknownPhone = !rawStr || ['unknown', 'anonymous', 'null', 'none', '{{phone_number}}'].includes(rawStr.toLowerCase());
    const cleanIdentifier = identifier ? safeText(identifier, 64).toUpperCase() : '';
    const phone = isUnknownPhone ? null : normalizePhone(rawStr);
    const registerUrl = `${cfg.publicUrl}/register`;

    if (!phone) {
      if (cleanIdentifier) {
        if (!cfg.allowIdentifierFallback) {
          return {
            allowed: false,
            role: 'unknown',
            status: 'identifier_fallback_disabled',
            phone: null,
            message: `Caller phone number required hai. Kripya apna registered number se call kijiye ya ${registerUrl} par register kijiye.`,
          };
        }
        const byId = await db.query(
          `SELECT r.id, r.property_id, r.name, r.phone, r.identifier, r.block_or_building,
                  r.room_or_flat, r.zone, r.status, r.kipps_contact_id, r.rejection_reason,
                  p.name AS property_name, p.type AS property_type, p.admin_label, p.admin_phone
           FROM residents r
           JOIN properties p ON p.id = r.property_id
           WHERE UPPER(r.identifier) = ? AND r.status = 'approved'
           LIMIT 1`,
          [cleanIdentifier]
        );
        if (byId.length === 0) {
          return {
            allowed: false,
            role: 'unknown',
            status: 'unregistered',
            phone: null,
            message: `Is ID (${cleanIdentifier}) ke saath koi approved resident nahi mila. Kripya ${registerUrl} par register kijiye ya ${'Chief Warden'} se approval ka wait kijiye.`,
          };
        }
        const resident = byId[0];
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
          phone: resident.phone,
          used_identifier_fallback: true,
          resident,
          open_tickets: openTickets,
          message: `${resident.name} verified by ID (${resident.identifier}, ${resident.block_or_building}, ${resident.room_or_flat}).`,
        };
      }

      if (isUnknownPhone) {
        return {
          allowed: false,
          role: 'unknown',
          status: 'missing_phone',
          phone: null,
          message: cfg.allowIdentifierFallback
            ? 'Mujhe aapka phone number nahi mila. Kripya apna roll number ya flat number batayein.'
            : `Phone number nahi mila. Kripya apne registered number se call kijiye ya ${registerUrl} par register kijiye.`,
        };
      }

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
      let escalatedTickets = [];
      try {
        escalatedTickets = await db.query(
          `SELECT t.id, r.block_or_building AS block, r.room_or_flat AS room,
                  t.location, t.category, t.priority, t.description,
                  t.scheduled_for, t.reopen_count, t.missed_visit_count,
                  s.name AS technician_name
           FROM tickets t
           LEFT JOIN residents r ON r.id = t.resident_id
           LEFT JOIN staff s ON s.id = t.assigned_to
           WHERE t.property_id = ? AND t.status = 'escalated'
           ORDER BY COALESCE(t.escalated_at, t.created_at) DESC
           LIMIT 10`,
          [admin.property_id]
        );
      } catch {
        escalatedTickets = [];
      }
      return {
        allowed: true,
        role: 'admin',
        status: 'active',
        next_step: escalatedTickets.length > 0 ? 'escalation_briefing' : 'status_overview',
        phone,
        user: admin,
        escalated_tickets: escalatedTickets,
        message: escalatedTickets.length > 0
          ? `${admin.admin_label || 'Chief Warden'} verified. ${escalatedTickets.length} escalated ticket(s) need attention.`
          : `${admin.admin_label || 'Chief Warden'} verified for ${admin.property_name}.`,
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
        `SELECT t.id, r.block_or_building AS block, r.room_or_flat AS room,
                t.location, t.zone, t.category, t.priority, t.description,
                t.status, t.scheduled_for, t.availability, t.due_at
         FROM tickets t
         LEFT JOIN residents r ON r.id = t.resident_id
         WHERE t.assigned_to = ? AND t.status IN ('open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated')
         ORDER BY FIELD(t.priority, 'safety', 'urgent', 'normal'), COALESCE(t.scheduled_for, t.due_at) ASC
         LIMIT 10`,
        [tech.id]
      );
      const nowMs = Date.now();
      const needsVisitCheck = assigned.some(
        (t) => ['scheduled', 'in_progress'].includes(t.status) && t.scheduled_for && new Date(t.scheduled_for).getTime() <= nowMs
      );
      const needsSchedule = assigned.some(
        (t) => ['open', 'assigned', 'reopened'].includes(t.status) && !t.scheduled_for
      );
      const nextStep = needsVisitCheck
        ? 'visit_check'
        : (needsSchedule ? 'collect_schedule' : 'report_progress');
      return {
        allowed: true,
        role: 'technician',
        status: 'active',
        next_step: nextStep,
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
        next_step: 'offer_registration',
        phone,
        message: `Aap FixMate par registered nahi hain. Main aapki registration request abhi bhej sakta hoon, ya aap ${registerUrl} par register kar sakte hain.`,
      };
    }

    const resident = residents[0];
    if (resident.status === 'pending') {
      return {
        allowed: false,
        role: 'resident',
        status: 'pending',
        phone,
        message: 'Aapka registration abhi approve nahi hua, Chief Warden ke approval ka wait kijiye.',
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
      `SELECT t.id, t.category, t.priority, t.status, t.location, t.description,
              t.availability, t.scheduled_for, t.due_at, s.name AS technician_name
       FROM tickets t
       LEFT JOIN staff s ON s.id = t.assigned_to
       WHERE t.resident_id = ? AND t.status IN ('open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated', 'resolved')
       ORDER BY t.created_at DESC
       LIMIT 5`,
      [resident.id]
    );

    const hasResolved = openTickets.some((t) => t.status === 'resolved');
    const hasScheduled = openTickets.some((t) => t.status === 'scheduled');
    const residentNextStep = hasResolved
      ? 'confirm_resolution'
      : (hasScheduled ? 'inform_schedule' : null);

    return {
      allowed: true,
      role: 'resident',
      status: 'approved',
      ...(residentNextStep ? { next_step: residentNextStep } : {}),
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
  async function pickTechnician(propertyId, category, { excludeIds = [] } = {}) {
    const excludeSet = new Set((excludeIds || []).map(Number).filter((n) => n > 0));
    const preferAllowlist = !cfg.mockCalls && cfg.outboundEnabled && Array.isArray(cfg.outboundAllowlist) && cfg.outboundAllowlist.length > 0;
    const allowSet = new Set(preferAllowlist ? cfg.outboundAllowlist : []);

    function chooseBest(rows) {
      const eligible = rows.filter((r) => !excludeSet.has(Number(r.id)));
      if (!eligible.length) return null;
      if (preferAllowlist) {
        eligible.sort((a, b) => {
          const aAllow = allowSet.has(a.phone) ? 0 : 1;
          const bAllow = allowSet.has(b.phone) ? 0 : 1;
          if (aAllow !== bAllow) return aAllow - bAllow;
          return Number(a.active_count || 0) - Number(b.active_count || 0) || Number(a.id) - Number(b.id);
        });
      }
      return eligible[0];
    }

    const candidates = await db.query(
      `SELECT s.id, s.name, s.phone, s.category,
              COUNT(t.id) AS active_count
       FROM staff s
       LEFT JOIN tickets t
         ON t.assigned_to = s.id
         AND t.status IN ('open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated')
       WHERE s.property_id = ? AND s.active = 1 AND s.category = ?
       GROUP BY s.id, s.name, s.phone, s.category
       ORDER BY active_count ASC, s.id ASC
       LIMIT 20`,
      [propertyId, category]
    );
    const best = chooseBest(candidates);
    if (best) return best;

    if (category !== 'other') {
      const fallback = await db.query(
        `SELECT s.id, s.name, s.phone, s.category,
                COUNT(t.id) AS active_count
         FROM staff s
         LEFT JOIN tickets t
           ON t.assigned_to = s.id
           AND t.status IN ('open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated')
         WHERE s.property_id = ? AND s.active = 1 AND s.category = 'other'
         GROUP BY s.id, s.name, s.phone, s.category
         ORDER BY active_count ASC, s.id ASC
         LIMIT 20`,
        [propertyId]
      );
      return chooseBest(fallback);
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
    identifier = null,
    description,
    availability = null,
    category = null,
    priority = null,
    location = null,
    zone = null,
    channel: ticketChannel = null,
    callId = null,
  }) {
    const ctx = await getContext(phone, { identifier });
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
    const cleanAvailability = availability ? safeText(availability, 200) : null;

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
        (property_id, resident_id, location, zone, category, priority, description, availability, channel, status, assigned_to, due_at, escalated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        resident.property_id,
        resident.id,
        ticketLocation,
        ticketZone,
        classified.category,
        classified.priority,
        cleanDescription,
        cleanAvailability,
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
      await insertCallLog(db, {
        ticketId,
        phone: resident.phone,
        direction: 'inbound',
        callId: String(callId).slice(0, 120),
        outcome: 'received',
        purpose: 'other',
        recipientRole: 'resident',
        recipientName: resident.name,
        recipientId: resident.id,
        residentId: resident.id,
        messageText: cleanDescription,
        category: classified.category,
        location: ticketLocation,
        complaintSnapshot: cleanDescription,
        trigger: 'agent',
      });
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
    if (isSafety) addTags.push('escalated');
    if (repeat.isRepeat) addTags.push('repeat-zone');
    const keepSet = new Set(addTags.map((t) => String(t).toLowerCase()));
    const removeTags = MANAGED_TICKET_TAGS.filter((t) => !keepSet.has(t));

    const syncRes = await kippsSync.syncContactSafe({
      entityType: 'ticket',
      entityId: ticketId,
      phone: resident.phone,
      name: resident.name,
      upsertPayload: {
        existingContactId: resident.kipps_contact_id,
        stage,
        addTags,
        removeTags,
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
      availability: cleanAvailability,
      channel: resolvedChannel,
      status,
      assigned_to: technician ? technician.id : null,
      due_at: dueAt,
      scheduled_for: null,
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
        purpose: 'safety_alert',
        trigger: 'agent',
      });
      await addTicketEvent(
        ticketId,
        'admin_voice_alert',
        `Safety voice alert to ${resident.admin_label || 'Chief Warden'} (${safetyCall.outcome})`
      );
    }

    // Do NOT invent an ETA before the technician commits to a scheduled slot
    const spokenMessage = isSafety
      ? `Emergency Ticket #${ticketId} darj ho gaya hai. ${resident.admin_label || 'Chief Warden'} ko turant alert aur call bhej diya gaya hai. Kripya door rahein.`
      : technician
        ? `Ticket #${ticketId} ban gaya hai (${classified.category}, ${classified.priority}). Technician ${technician.name} se time pucha ja raha hai, confirm hote hi aapko inform kiya jayega.`
        : `Ticket #${ticketId} ban gaya hai (${classified.category}, ${classified.priority}). Technician assign karke unse time confirm hone par aapko inform kiya jayega.`;

    return {
      ok: true,
      allowed: true,
      created: true,
      duplicate: false,
      ticket: ticketRecord,
      technician: technician ? { id: technician.id, name: technician.name, category: technician.category } : null,
      eta: null,
      scheduled_for: null,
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
      const scheduledLabel = ticket.scheduled_for ? formatIstSlot(ticket.scheduled_for) : null;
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
          scheduled_for: ticket.scheduled_for || null,
          availability: ticket.availability || null,
        },
        message: scheduledLabel
          ? `Ticket #${ticket.id} (${ticket.category}) ka status '${ticket.status}' hai. ${ticket.technician_name || 'Technician'} ${scheduledLabel.day} ${scheduledLabel.time} baje aayenge.`
          : `Ticket #${ticket.id} (${ticket.category}) ka status '${ticket.status}' hai. ${ticket.technician_name ? `Technician ${ticket.technician_name} se time confirm hona baaki hai.` : 'Technician assign ho raha hai.'}`,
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

  /**
   * Build concise chronological history summary from ticket_events for admin escalations.
   */
  async function buildTicketHistorySummary(ticketId) {
    const events = await db.query(
      'SELECT event_type, note, created_at FROM ticket_events WHERE ticket_id = ? ORDER BY id ASC LIMIT 25',
      [ticketId]
    );
    if (!events.length) return 'No events recorded.';
    return events
      .map((e) => `${e.event_type}${e.note ? `: ${e.note}` : ''}`)
      .join(' | ')
      .slice(0, 700);
  }

  /**
   * Load full ticket joined with resident, assigned technician, and property details.
   */
  async function loadTicketFull(ticketId) {
    const rows = await db.query(
      `SELECT t.*,
              r.name AS resident_name, r.phone AS resident_phone, r.identifier AS resident_identifier,
              r.block_or_building, r.room_or_flat, r.kipps_contact_id AS resident_kipps_contact_id,
              s.name AS technician_name, s.phone AS technician_phone, s.category AS technician_category,
              p.name AS property_name, p.admin_label, p.admin_phone
       FROM tickets t
       JOIN residents r ON r.id = t.resident_id
       JOIN properties p ON p.id = t.property_id
       LEFT JOIN staff s ON s.id = t.assigned_to
       WHERE t.id = ?
       LIMIT 1`,
      [ticketId]
    );
    return rows[0] || null;
  }

  /**
   * Compute and sync Kipps Contact stage & tags from the resident's LATEST ACTIVE ticket
   * (never overwritten by a closed ticket while another ticket is still active).
   * Removes stale `escalated`, category, and priority tags so tags reflect ONLY the latest active ticket.
   * If no active ticket exists: uses "Closed" (if any closed ticket exists) or "Registered",
   * with NO stale category/priority/escalated tags.
   */
  async function syncResidentStageForTicket(ticket, fallbackStage, extraTags = [], extraFields = {}) {
    let activeRows = [];
    try {
      activeRows = await db.query(
        `SELECT id, category, priority, status, zone, scheduled_for
         FROM tickets
         WHERE resident_id = ? AND status IN ('open', 'assigned', 'scheduled', 'in_progress', 'reopened', 'escalated', 'resolved')
         ORDER BY id DESC`,
        [ticket.resident_id]
      );
    } catch {
      activeRows = [];
    }

    const sourceTicket = activeRows[0] || null;
    const hasActiveEscalated = activeRows.some((t) => t.status === 'escalated');
    let resolvedStage;
    let tags;
    let customFields;

    if (sourceTicket) {
      resolvedStage = TICKET_STATUS_TO_STAGE[sourceTicket.status] || fallbackStage;
      tags = ['approved-resident', sourceTicket.category, sourceTicket.priority, ...extraTags];
      if (hasActiveEscalated) tags.push('escalated');
      customFields = {
        role: 'resident',
        property: ticket.property_name,
        block: ticket.block_or_building,
        room: ticket.room_or_flat,
        zone: sourceTicket.zone || ticket.zone,
        last_ticket_id: String(sourceTicket.id),
        category: sourceTicket.category,
        priority: sourceTicket.priority,
        ...(sourceTicket.scheduled_for ? { scheduled_for: new Date(sourceTicket.scheduled_for).toISOString() } : {}),
        ...extraFields,
      };
    } else {
      // No active ticket -> check if resident has any closed ticket, else Registered
      let closedRows = [];
      try {
        closedRows = await db.query(
          "SELECT id, category, priority, zone FROM tickets WHERE resident_id = ? AND status = 'closed' ORDER BY id DESC LIMIT 1",
          [ticket.resident_id]
        );
      } catch {
        closedRows = [];
      }
      const lastClosed = closedRows[0] || null;
      resolvedStage = lastClosed ? 'Closed' : 'Registered';
      // Drop stale escalated/category/priority tags when resident has no active ticket
      tags = ['approved-resident', ...extraTags.filter((t) => t !== 'escalated')];
      customFields = {
        role: 'resident',
        property: ticket.property_name,
        block: ticket.block_or_building,
        room: ticket.room_or_flat,
        zone: lastClosed?.zone || ticket.zone,
        ...(lastClosed ? { last_ticket_id: String(lastClosed.id), category: lastClosed.category, priority: lastClosed.priority } : {}),
        ...extraFields,
      };
    }

    const dedupTags = [...new Set(tags.filter(Boolean))];
    const keepSet = new Set(dedupTags.map((t) => String(t).toLowerCase()));
    const removeTags = MANAGED_TICKET_TAGS.filter((t) => !keepSet.has(t));

    return kippsSync.syncContactSafe({
      entityType: 'ticket',
      entityId: sourceTicket ? sourceTicket.id : ticket.id,
      phone: ticket.resident_phone,
      name: ticket.resident_name,
      upsertPayload: {
        existingContactId: ticket.resident_kipps_contact_id || null,
        stage: resolvedStage,
        addTags: dedupTags,
        removeTags,
        customFields,
        source: ticket.channel === 'whatsapp' ? 'WHATSAPP' : 'VOICE_CALL',
      },
    });
  }

  /**
   * update_ticket (technician or admin only).
   * Supports status: 'in_progress', 'scheduled' (requires valid future `scheduled_for` within 7 days), or 'resolved'.
   * Strict ownership check: technician can only update tickets assigned to them.
   */
  async function updateTicket({ phone, ticketId, status = null, scheduledFor = null, cannotAttend = false, note = '' }) {
    const ctx = await getContext(phone);
    if (!ctx.allowed || (ctx.role !== 'technician' && ctx.role !== 'admin')) {
      return {
        ok: false,
        allowed: false,
        message: 'Sirf assigned technician ya admin ticket update kar sakte hain.',
      };
    }

    const id = Number(ticketId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError(400, 'Valid ticket_id is required', 'INVALID_TICKET_ID');
    }

    const ticket = await loadTicketFull(id);
    if (!ticket) {
      return { ok: false, allowed: true, message: `Ticket #${id} nahi mila.` };
    }
    if (ctx.role === 'technician' && ticket.assigned_to !== ctx.technician.id) {
      return { ok: false, allowed: false, message: 'Yeh ticket aapko assigned nahi hai.' };
    }

    const cleanNote = safeText(note, 300);

    // Handle technician decline (`cannot_attend: true`) -> reassign or escalate to Chief Warden
    if (cannotAttend === true) {
      const declinerName = ctx.role === 'technician' ? ctx.technician.name : (ticket.technician_name || 'Technician');
      await addTicketEvent(
        id,
        'technician_declined',
        `${declinerName} cannot attend${cleanNote ? `: ${cleanNote}` : ''}`
      );
      const nextTech = await pickTechnician(ticket.property_id, ticket.category, {
        excludeIds: ticket.assigned_to ? [ticket.assigned_to] : [],
      });

      if (nextTech) {
        await db.query(
          "UPDATE tickets SET assigned_to = ?, status = 'assigned', scheduled_for = NULL, reminder_sent_at = NULL, scheduled_reminder_sent_at = NULL WHERE id = ?",
          [nextTech.id, id]
        );
        await addTicketEvent(id, 'reassigned', `Reassigned from ${declinerName} to ${nextTech.name} (${nextTech.category})`);
        const techNotify = await activeChannel.notifyTechnicianAssigned({
          ticket: { ...ticket, assigned_to: nextTech.id, status: 'assigned', scheduled_for: null },
          technician: nextTech,
          resident: { id: ticket.resident_id, name: ticket.resident_name, phone: ticket.resident_phone },
          trigger: 'agent',
        });
        await addTicketEvent(id, 'technician_notified', `Notified ${nextTech.name} via ${activeChannel.name} (${techNotify.outcome})`);
        if (ticket.admin_phone) {
          await voiceFallback.notifyEscalation({
            ticket: { ...ticket, status: 'assigned' },
            adminPhone: ticket.admin_phone,
            adminLabel: ticket.admin_label || 'Chief Warden',
            summary: `${declinerName} declined Ticket #${id} (${ticket.location}). Reassigned to ${nextTech.name}.`,
            purpose: 'chief_warden_escalation',
            trigger: 'agent',
          });
        }
        await syncResidentStageForTicket(ticket, 'Assigned');
        return {
          ok: true,
          allowed: true,
          ticket_id: id,
          status: 'assigned',
          reassigned: true,
          technician: { id: nextTech.id, name: nextTech.name },
          message: `Samajh gaya. Ticket #${id} ${nextTech.name} ko reassign kar diya gaya hai aur ${ticket.admin_label || 'Chief Warden'} ko inform kar diya hai.`,
        };
      }

      // No replacement technician available -> escalate immediately to Chief Warden
      await db.query(
        "UPDATE tickets SET status = 'escalated', escalated_at = ? WHERE id = ?",
        [new Date(), id]
      );
      await addTicketEvent(id, 'escalated', `No replacement technician available after ${declinerName} declined.`);
      if (ticket.admin_phone) {
        await voiceFallback.notifyEscalation({
          ticket: { ...ticket, status: 'escalated' },
          adminPhone: ticket.admin_phone,
          adminLabel: ticket.admin_label || 'Chief Warden',
          summary: `${declinerName} declined Ticket #${id} (${ticket.location}). No other active ${ticket.category} technician available.`,
          purpose: 'chief_warden_escalation',
          trigger: 'agent',
        });
      }
      await syncResidentStageForTicket(ticket, 'Escalated', ['escalated']);
      return {
        ok: true,
        allowed: true,
        ticket_id: id,
        status: 'escalated',
        reassigned: false,
        escalated: true,
        message: `Koi aur ${ticket.category} technician available nahi tha. Ticket #${id} ${ticket.admin_label || 'Chief Warden'} ko escalate kar diya gaya hai.`,
      };
    }

    const nextStatus = String(status || '').trim().toLowerCase();
    if (!['in_progress', 'scheduled', 'resolved'].includes(nextStatus)) {
      throw new AppError(400, "Status must be 'in_progress', 'scheduled', or 'resolved'", 'INVALID_STATUS');
    }
    const now = new Date();
    let scheduledDate = null;
    let scheduledLabel = null;
    let residentPrompt = null;

    if (nextStatus === 'scheduled') {
      const check = validateScheduledFor(scheduledFor, now);
      if (!check.ok) {
        return {
          ok: false,
          allowed: true,
          code: 'INVALID_SCHEDULED_FOR',
          message: check.message,
        };
      }
      scheduledDate = check.date;
      scheduledLabel = formatIstSlot(scheduledDate, now);

      await db.query(
        "UPDATE tickets SET status = 'scheduled', scheduled_for = ?, scheduled_reminder_sent_at = NULL WHERE id = ?",
        [scheduledDate, id]
      );
      await addTicketEvent(
        id,
        'scheduled',
        `${ctx.role} (${ctx.role === 'technician' ? ctx.technician.name : ctx.user.name}) scheduled visit for ${scheduledLabel.full} IST (${scheduledDate.toISOString()})${cleanNote ? ` - ${cleanNote}` : ''}`
      );
    } else if (nextStatus === 'resolved') {
      await db.query(
        "UPDATE tickets SET status = 'resolved', resolved_at = ? WHERE id = ?",
        [now, id]
      );
      await addTicketEvent(
        id,
        'resolved',
        `${ctx.role} (${ctx.role === 'technician' ? ctx.technician.name : ctx.user.name}): ${cleanNote || nextStatus}`
      );
    } else {
      await db.query("UPDATE tickets SET status = 'in_progress' WHERE id = ?", [id]);
      await addTicketEvent(
        id,
        'in_progress',
        `${ctx.role} (${ctx.role === 'technician' ? ctx.technician.name : ctx.user.name}): ${cleanNote || nextStatus}`
      );
    }

    const stage = TICKET_STATUS_TO_STAGE[nextStatus];
    const extraFields = scheduledDate ? { scheduled_for: scheduledDate.toISOString() } : {};
    const kippsSyncRes = await syncResidentStageForTicket(ticket, stage, [], extraFields);

    if (nextStatus === 'scheduled') {
      residentPrompt = await activeChannel.notifyResidentScheduled({
        ticket: { ...ticket, status: nextStatus, scheduled_for: scheduledDate },
        resident: { name: ticket.resident_name, phone: ticket.resident_phone },
        technician: { name: ticket.technician_name || 'Technician', phone: ticket.technician_phone },
        scheduledLabel,
      });
      await addTicketEvent(
        id,
        'resident_scheduled_notified',
        `Informed resident of slot ${scheduledLabel.full} IST via ${activeChannel.name} (${residentPrompt.outcome})`
      );
    } else if (nextStatus === 'resolved') {
      residentPrompt = await activeChannel.askResidentConfirmation({
        ticket: { ...ticket, status: nextStatus },
        resident: { name: ticket.resident_name, phone: ticket.resident_phone },
      });
      await addTicketEvent(
        id,
        'confirmation_requested',
        `Asked resident confirmation via ${activeChannel.name} (${residentPrompt.outcome})`
      );
    }

    const spokenMessage = nextStatus === 'scheduled'
      ? `Ticket #${id} ${scheduledLabel.day} ${scheduledLabel.time} baje ke liye schedule ho gaya hai. Resident ko inform kar diya gaya hai.`
      : nextStatus === 'resolved'
        ? `Ticket #${id} resolved mark ho gaya hai. Resident se confirmation liya ja raha hai.`
        : `Ticket #${id} in progress mark ho gaya hai. Shukriya!`;

    return {
      ok: true,
      allowed: true,
      ticket_id: id,
      status: nextStatus,
      scheduled_for: scheduledDate ? scheduledDate.toISOString() : null,
      stage,
      kipps_sync: kippsSyncRes,
      resident_prompt: residentPrompt,
      message: spokenMessage,
    };
  }

  /**
   * confirm_ticket (resident owner or admin).
   * - confirmed=true  -> status='closed', stage='Closed'
   * - confirmed=false -> reopen_count+1; 1st reopen='reopened', 2nd reopen='escalated' (+ full history + admin call!)
   * - optional rating (1-5) saved on ticket + synced to Kipps Contact `last_rating`.
   */
  async function confirmTicket({ phone, ticketId, confirmed = null, rating = null, note = '' }) {
    const ctx = await getContext(phone);
    if (!ctx.allowed || (ctx.role !== 'resident' && ctx.role !== 'admin')) {
      return {
        ok: false,
        allowed: false,
        message: ctx.allowed ? 'Sirf resident ya admin ticket confirm kar sakte hain.' : ctx.message,
      };
    }

    const id = Number(ticketId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError(400, 'Valid ticket_id is required', 'INVALID_TICKET_ID');
    }

    const ticket = await loadTicketFull(id);
    if (!ticket) {
      return { ok: false, allowed: true, message: `Ticket #${id} nahi mila.` };
    }
    if (ctx.role === 'resident' && ticket.resident_id !== ctx.resident.id) {
      return { ok: false, allowed: false, message: 'Yeh ticket aapka nahi hai.' };
    }

    const cleanNote = safeText(note, 300);
    const hasRating = rating !== null && rating !== undefined && rating !== '';
    let parsedRating = null;
    if (hasRating) {
      parsedRating = Number(rating);
      if (!Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
        throw new AppError(400, 'Rating must be an integer between 1 and 5', 'INVALID_RATING');
      }
      await db.query('UPDATE tickets SET rating = ? WHERE id = ?', [parsedRating, id]);
      await addTicketEvent(id, 'rating_received', `Resident rated ${parsedRating}/5${cleanNote ? ` - ${cleanNote}` : ''}`);
    }

    const timers = getTimers(cfg.demoMode);
    let nextStatus = ticket.status;
    let nextReopenCount = Number(ticket.reopen_count || 0);
    let escalated = false;
    let escalationCall = null;
    let techNotify = null;
    let message = '';

    if (confirmed === true) {
      nextStatus = 'closed';
      await db.query("UPDATE tickets SET status = 'closed', closed_at = ? WHERE id = ?", [new Date(), id]);
      await addTicketEvent(id, 'closed', `Resident confirmed fixed${cleanNote ? `: ${cleanNote}` : ''}`);
      message = parsedRating
        ? `Shukriya! Ticket #${id} band ho gaya hai aur aapki ${parsedRating}/5 rating save ho gayi hai.`
        : `Shukriya! Ticket #${id} band ho gaya hai.`;
    } else if (confirmed === false) {
      nextReopenCount = Number(ticket.reopen_count || 0) + 1;
      if (nextReopenCount >= timers.maxReopensBeforeEscalation) {
        nextStatus = 'escalated';
        escalated = true;
        await db.query(
          "UPDATE tickets SET status = 'escalated', reopen_count = ?, escalated_at = ? WHERE id = ?",
          [nextReopenCount, new Date(), id]
        );
        await addTicketEvent(
          id,
          'escalated',
          `Escalated automatically after ${nextReopenCount} reopens${cleanNote ? `: ${cleanNote}` : ''}`
        );
        const history = await buildTicketHistorySummary(id);
        if (ticket.admin_phone) {
          escalationCall = await voiceFallback.notifyEscalation({
            ticket: { ...ticket, status: 'escalated', reopen_count: nextReopenCount },
            adminPhone: ticket.admin_phone,
            adminLabel: ticket.admin_label || 'Chief Warden',
            summary: `Reopened ${nextReopenCount} times. History: ${history}`,
            purpose: 'chief_warden_escalation',
            trigger: 'agent',
          });
          await addTicketEvent(id, 'admin_voice_alert', `Reopen escalation call (${escalationCall.outcome})`);
        }
        message = `Maaf kijiye. Ticket #${id} dusri baar reopen hua hai, isliye turant ${ticket.admin_label || 'Chief Warden'} ko full history ke saath escalate kar diya gaya hai.`;
      } else {
        nextStatus = 'reopened';
        await db.query(
          "UPDATE tickets SET status = 'reopened', reopen_count = ?, resolved_at = NULL, scheduled_for = NULL, scheduled_reminder_sent_at = NULL WHERE id = ?",
          [nextReopenCount, id]
        );
        await addTicketEvent(id, 'reopened', `Reopened (#${nextReopenCount})${cleanNote ? `: ${cleanNote}` : ''}`);
        await addTicketEvent(id, 'admin_reopen_notice', `Chief Warden informed of reopen #${nextReopenCount}`);
        if (ticket.technician_phone) {
          techNotify = await activeChannel.notifyTechnicianReopened({
            ticket: { ...ticket, status: 'reopened', scheduled_for: null },
            technician: { id: ticket.assigned_to, name: ticket.technician_name, phone: ticket.technician_phone },
            resident: { id: ticket.resident_id, name: ticket.resident_name, phone: ticket.resident_phone },
            trigger: 'agent',
          });
          await addTicketEvent(id, 'technician_notified', `Called technician for reopened ticket (${techNotify.outcome})`);
        }
        message = `Ticket #${id} reopen ho gaya hai. Technician se dobara time pucha jayega aur ${ticket.admin_label || 'Chief Warden'} ko inform kar diya gaya hai.`;
      }
    } else if (parsedRating !== null) {
      message = `Aapki ${parsedRating}/5 rating Ticket #${id} ke liye save ho gayi hai. Shukriya!`;
    } else {
      throw new AppError(400, 'Provide confirmed (true/false) or rating (1-5)', 'MISSING_ACTION');
    }

    const stage = TICKET_STATUS_TO_STAGE[nextStatus] || 'Closed';
    const extraFields = parsedRating !== null ? { last_rating: String(parsedRating) } : {};
    const extraTags = escalated ? ['escalated'] : [];
    const kippsSyncRes = await syncResidentStageForTicket(ticket, stage, extraTags, extraFields);

    return {
      ok: true,
      allowed: true,
      ticket_id: id,
      status: nextStatus,
      reopen_count: nextReopenCount,
      rating: parsedRating,
      escalated,
      stage,
      kipps_sync: kippsSyncRes,
      escalation_call: escalationCall,
      technician_notification: techNotify,
      message,
    };
  }

  /**
   * escalate_ticket (resident owner, assigned technician, or admin).
   * Used for angry caller, failed understanding twice, safety, or manual escalation.
   */
  async function escalateTicket({ phone, ticketId = null, reason = 'manual_escalation' }) {
    const ctx = await getContext(phone);
    const cleanReason = safeText(reason, 250) || 'manual_escalation';

    if (!ctx.allowed) {
      return { ok: false, allowed: false, message: ctx.message };
    }

    // Call-level handoff without an existing ticket ID
    if (!ticketId) {
      const propertyRows = await db.query(
        'SELECT id, admin_label, admin_phone FROM properties WHERE id = ? LIMIT 1',
        [ctx.resident?.property_id || ctx.technician?.property_id || ctx.user?.property_id || 1]
      );
      const prop = propertyRows[0];
      let handoffCall = null;
      if (prop?.admin_phone) {
        handoffCall = await voiceFallback.notifyEscalation({
          ticket: { id: 0, priority: 'urgent', location: ctx.resident?.room_or_flat || 'Call', zone: ctx.resident?.zone || 'General' },
          adminPhone: prop.admin_phone,
          adminLabel: prop.admin_label || 'Chief Warden',
          summary: `Call handoff (${cleanReason}) from ${ctx.phone}`,
          purpose: 'chief_warden_escalation',
          trigger: 'agent',
        });
      }
      return {
        ok: true,
        allowed: true,
        escalated: true,
        handoff: true,
        reason: cleanReason,
        escalation_call: handoffCall,
        message: `Main aapki call turant ${prop?.admin_label || 'Chief Warden'} ko escalate kar raha hoon.`,
      };
    }

    const id = Number(ticketId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError(400, 'Valid ticket_id is required', 'INVALID_TICKET_ID');
    }

    const ticket = await loadTicketFull(id);
    if (!ticket) {
      return { ok: false, allowed: true, message: `Ticket #${id} nahi mila.` };
    }
    if (ctx.role === 'resident' && ticket.resident_id !== ctx.resident.id) {
      return { ok: false, allowed: false, message: 'Yeh ticket aapka nahi hai.' };
    }
    if (ctx.role === 'technician' && ticket.assigned_to !== ctx.technician.id) {
      return { ok: false, allowed: false, message: 'Yeh ticket aapko assigned nahi hai.' };
    }

    await db.query(
      "UPDATE tickets SET status = 'escalated', escalated_at = ? WHERE id = ?",
      [new Date(), id]
    );
    await addTicketEvent(id, 'escalated', `Escalated by ${ctx.role}: ${cleanReason}`);

    const history = await buildTicketHistorySummary(id);
    let escalationCall = null;
    if (ticket.admin_phone) {
      escalationCall = await voiceFallback.notifyEscalation({
        ticket: { ...ticket, status: 'escalated' },
        adminPhone: ticket.admin_phone,
        adminLabel: ticket.admin_label || 'Chief Warden',
        summary: `Reason: ${cleanReason}. History: ${history}`,
        purpose: 'chief_warden_escalation',
        trigger: ctx.role === 'admin' ? 'admin' : 'agent',
      });
      await addTicketEvent(id, 'admin_voice_alert', `Escalation voice call (${escalationCall.outcome})`);
    }

    const kippsSyncRes = await syncResidentStageForTicket(ticket, 'Escalated', ['escalated']);

    return {
      ok: true,
      allowed: true,
      ticket_id: id,
      status: 'escalated',
      stage: 'Escalated',
      reason: cleanReason,
      kipps_sync: kippsSyncRes,
      escalation_call: escalationCall,
      message: `Ticket #${id} ko ${ticket.admin_label || 'Chief Warden'} ke paas escalate kar diya gaya hai.`,
    };
  }

  /**
   * Plain-JSON post-call webhook fallback (`POST /api/agent/post_call_webhook`).
   * Used when the Kipps voicebot cannot call custom HTTP tools live during the call.
   * Idempotent on `call_id` / `room_name` / `phone_call_id`.
   */
  async function handlePostCallWebhook(payload = {}) {
    const rawCallId = payload.call_id || payload.phone_call_id || payload.room_name || null;
    const callId = rawCallId ? String(rawCallId).trim().slice(0, 120) : null;
    const phone = payload.caller_number || payload.from_phone_number || payload.phone || payload.end_user_number || '';

    // Idempotency check: if we already processed this call_id with a ticket, return it
    if (callId) {
      const existingLogs = await db.query(
        'SELECT ticket_id FROM call_logs WHERE kipps_call_id = ? AND ticket_id IS NOT NULL LIMIT 1',
        [callId]
      );
      if (existingLogs.length > 0) {
        return {
          ok: true,
          idempotent_replay: true,
          created: false,
          ticket_id: existingLogs[0].ticket_id,
          call_id: callId,
          message: `Call ${callId} already processed as Ticket #${existingLogs[0].ticket_id}.`,
        };
      }
    }

    // Extract description from summary or transcript (supports string or array of turns)
    let description = payload.transcript_summary || payload.summary || payload.description || payload.complaint || '';
    if (!description && payload.call_transcript) {
      if (typeof payload.call_transcript === 'string') {
        description = payload.call_transcript;
      } else if (Array.isArray(payload.call_transcript)) {
        const userTurns = payload.call_transcript
          .filter((t) => !t.role || String(t.role).toLowerCase() === 'user')
          .map((t) => t.text || t.content || t.message || '')
          .filter(Boolean);
        description = userTurns.join(' ');
      }
    }

    const result = await createTicket({
      phone,
      description: String(description || '').trim(),
      category: payload.category || null,
      priority: payload.priority || null,
      location: payload.location || null,
      zone: payload.zone || null,
      channel: 'voice',
      callId,
    });

    return {
      ...result,
      via: 'post_call_webhook',
      call_id: callId,
      idempotent_replay: false,
    };
  }

  /**
   * Voice self-registration for unknown callers (`POST /api/agent/request_registration`).
   * - Phone must come from caller and normalize to E.164.
   * - Rejects duplicate phones cleanly.
   * - Applies guardian-number hash blocklist check.
   * - Matches `identifier` in default property's `roster`; pre-fills name/block/room/zone/email if matched.
   * - NEVER auto-approves — always creates `status = 'pending'`.
   */
  async function requestRegistration({ phone: rawPhone, identifier: rawIdentifier, name: rawName = null, propertyId = 1 }) {
    const rawStr = rawPhone === null || rawPhone === undefined ? '' : String(rawPhone).trim();
    const isUnknownPhone = !rawStr || ['unknown', 'anonymous', 'null', 'none', '{{phone_number}}'].includes(rawStr.toLowerCase());
    const phone = isUnknownPhone ? null : normalizePhone(rawStr);
    if (!phone) {
      return {
        ok: false,
        created: false,
        code: 'INVALID_PHONE',
        message: 'Aapka mobile number sahi se nahi mila. Kripya apne registered SIM number se call kijiye ya website par register kijiye.',
      };
    }

    const identifier = safeText(rawIdentifier, 64).toUpperCase();
    if (!identifier) {
      return {
        ok: false,
        created: false,
        code: 'MISSING_IDENTIFIER',
        message: 'Registration ke liye apna roll number ya flat number batayein.',
      };
    }

    const propId = Number(propertyId) || 1;
    const propRows = await db.query(
      'SELECT id, name, type, admin_label FROM properties WHERE id = ? LIMIT 1',
      [propId]
    );
    const property = propRows[0] || { id: 1, name: 'MBM Boys Hostel, Jodhpur', admin_label: 'Chief Warden' };
    const adminLabel = property.admin_label || 'Chief Warden';

    // 1. Reject duplicate phone with spoken-friendly status message
    const existing = await db.query(
      'SELECT id, status, name FROM residents WHERE phone = ? LIMIT 1',
      [phone]
    );
    if (existing.length > 0) {
      const ex = existing[0];
      if (ex.status === 'pending') {
        return {
          ok: false,
          created: false,
          duplicate: true,
          status: 'pending',
          code: 'DUPLICATE_PHONE',
          message: `Aapka registration pehle se pending hai. ${adminLabel} ke approval ka wait kijiye.`,
        };
      }
      if (ex.status === 'approved') {
        return {
          ok: false,
          created: false,
          duplicate: true,
          status: 'approved',
          code: 'ALREADY_APPROVED',
          message: 'Aapka number pehle se approved hai. Aap seedha apni complaint bata sakte hain.',
        };
      }
      return {
        ok: false,
        created: false,
        duplicate: true,
        status: ex.status,
        code: 'DUPLICATE_PHONE',
        message: `Yeh number pehle se ${ex.status} hai. Kripya ${adminLabel} se sampark kijiye.`,
      };
    }

    // 2. Guardian / parent number block (hash-only check)
    const guardianHash = hashGuardianPhone(phone, cfg.security?.guardianHashSalt);
    if (guardianHash) {
      const gRows = await db.query(
        'SELECT id FROM guardian_phone_hashes WHERE property_id = ? AND phone_hash = ? LIMIT 1',
        [property.id, guardianHash]
      );
      if (gRows.length > 0) {
        return {
          ok: false,
          created: false,
          code: 'GUARDIAN_NUMBER_BLOCKED',
          message: 'Yeh guardian ka number lag raha hai. Kripya apna khud ka mobile number use kijiye.',
        };
      }
    }

    // 3. Look up identifier in official roster for the default property
    const rosterRows = await db.query(
      `SELECT id, identifier, name, email, block_or_building, room_or_flat, zone
       FROM roster
       WHERE property_id = ? AND UPPER(identifier) = ?
       LIMIT 1`,
      [property.id, identifier]
    );
    const matched = rosterRows[0] || null;
    const rosterMatch = Boolean(matched);

    const name = rosterMatch && matched.name ? matched.name : safeText(rawName, 120);
    if (!name) {
      return {
        ok: false,
        created: false,
        roster_match: false,
        code: 'NEED_NAME',
        message: `Roll number ${identifier} records mein nahi mila. Kripya apna poora naam batayein taaki request bhej sakein.`,
      };
    }

    const email = rosterMatch && matched.email ? matched.email : null;
    const block = rosterMatch && matched.block_or_building ? matched.block_or_building : 'Pending Verification';
    const room = rosterMatch && matched.room_or_flat ? matched.room_or_flat : 'TBD';
    const zone = rosterMatch && matched.zone ? matched.zone : 'General';

    // 4. ALWAYS create as pending (never auto-approve)
    const ins = await db.query(
      `INSERT INTO residents
        (property_id, name, phone, email, identifier, block_or_building, room_or_flat, zone, status, roster_match)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [property.id, name, phone, email, identifier, block, room, zone, rosterMatch ? 1 : 0]
    );

    try {
      await writeAuditLog(db, {
        actorId: null,
        action: 'resident.voice_self_register',
        target: `resident:${ins.insertId} id:${identifier} phone:${maskPhone(phone)} roster_match:${rosterMatch}`,
      });
    } catch {
      // Non-fatal
    }

    return {
      ok: true,
      created: true,
      id: ins.insertId,
      name,
      phone,
      identifier,
      block_or_building: block,
      room_or_flat: room,
      zone,
      status: 'pending',
      roster_match: rosterMatch,
      message: rosterMatch
        ? `Dhanyavaad ${name}. Aapki registration request (${identifier}) bhej di gayi hai. ${adminLabel} jald approve kar denge.`
        : `Dhanyavaad ${name}. Aapki manual registration request bhej di gayi hai. ${adminLabel} check karke jald approve kar denge.`,
    };
  }

  /**
   * set_availability (resident owner or admin).
   * Lets a resident report when they will be in the room (or why they are unavailable for a scheduled visit).
   * Clears the old slot and re-notifies the technician to propose a new time.
   */
  async function setAvailability({ phone, ticketId, availability = null, notAvailableReason = null }) {
    const ctx = await getContext(phone);
    if (!ctx.allowed || (ctx.role !== 'resident' && ctx.role !== 'admin')) {
      return {
        ok: false,
        allowed: false,
        message: ctx.allowed ? 'Sirf resident ya admin availability update kar sakte hain.' : ctx.message,
      };
    }

    const id = Number(ticketId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError(400, 'Valid ticket_id is required', 'INVALID_TICKET_ID');
    }

    const ticket = await loadTicketFull(id);
    if (!ticket) {
      return { ok: false, allowed: true, message: `Ticket #${id} nahi mila.` };
    }
    if (ctx.role === 'resident' && ticket.resident_id !== ctx.resident.id) {
      return { ok: false, allowed: false, message: 'Yeh ticket aapka nahi hai.' };
    }

    const cleanAvail = safeText(availability, 200);
    const cleanReason = safeText(notAvailableReason, 200);
    const combined = cleanAvail && cleanReason
      ? `${cleanAvail} (note: ${cleanReason})`
      : (cleanAvail || (cleanReason ? `Not available: ${cleanReason}` : ''));
    if (!combined) {
      throw new AppError(400, 'Provide availability or not_available_reason', 'MISSING_AVAILABILITY');
    }

    await db.query(
      "UPDATE tickets SET availability = ?, scheduled_for = NULL, scheduled_reminder_sent_at = NULL, status = 'assigned' WHERE id = ?",
      [combined.slice(0, 200), id]
    );
    await addTicketEvent(
      id,
      'availability_updated',
      `Resident updated availability: ${combined.slice(0, 200)}`
    );

    let techNotify = null;
    if (ticket.technician_phone) {
      techNotify = await activeChannel.notifyTechnicianAssigned({
        ticket: { ...ticket, status: 'assigned', availability: combined.slice(0, 200), scheduled_for: null },
        technician: { id: ticket.assigned_to, name: ticket.technician_name, phone: ticket.technician_phone },
        resident: { id: ticket.resident_id, name: ticket.resident_name, phone: ticket.resident_phone },
        trigger: 'agent',
      });
      await addTicketEvent(id, 'technician_notified', `Re-notified ${ticket.technician_name} with new availability (${techNotify.outcome})`);
    }
    await syncResidentStageForTicket(ticket, 'Assigned');

    return {
      ok: true,
      allowed: true,
      ticket_id: id,
      status: 'assigned',
      availability: combined.slice(0, 200),
      technician_notification: techNotify,
      message: `Dhanyavaad. Ticket #${id} ke liye aapki new availability save ho gayi hai. Technician ${ticket.technician_name || ''} se naya time confirm karke aapko bataya jayega.`,
    };
  }

  return {
    getContext,
    createTicket,
    getTicketStatus,
    updateTicket,
    confirmTicket,
    escalateTicket,
    setAvailability,
    handlePostCallWebhook,
    requestRegistration,
    buildTicketHistorySummary,
    loadTicketFull,
    syncResidentStageForTicket,
    pickTechnician,
    findDuplicateOpenTicket,
    checkRepeatFault,
    addTicketEvent,
    ACTIVE_TICKET_STATUSES,
  };
}

module.exports = { createTicketService, ...createTicketService(), ACTIVE_TICKET_STATUSES, formatEta };
