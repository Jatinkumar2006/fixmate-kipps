/**
 * Voice channel adapter (primary channel for FixMate demo).
 * Shares identical interface with channels/whatsapp.js.
 *
 * Uses kipps.triggerOutboundCall() which honors MOCK_CALLS=true|false
 * (real outbound calls go through POST /campaign/webhook/{campaign_uuid}/inbound/).
 */

const { config } = require('../../config');
const defaultKipps = require('../kipps');
const defaultDb = require('../../db');
const { insertCallLog } = require('../../utils/callLogs');
const { evaluateOutboundGuard } = require('../outboundGuard');

function createVoiceChannel({ kipps = defaultKipps, db = defaultDb, cfg = config } = {}) {
  const name = 'voice';

  async function sendNotification({
    phone,
    recipientName = '',
    recipientRole = 'other',
    recipientId = null,
    residentId = null,
    purpose = 'other',
    priority = 'normal',
    category = null,
    location = null,
    complaintSnapshot = null,
    trigger = 'system',
    message,
    context = {},
    ticketId = null,
  }) {
    const guard = await evaluateOutboundGuard({
      db,
      cfg,
      phone,
      ticketId,
      purpose,
      priority,
    });

    if (!guard.allowed) {
      await insertCallLog(db, {
        ticketId,
        phone,
        direction: 'outbound',
        callId: null,
        outcome: guard.outcome,
        callStatus: guard.outcome,
        purpose,
        recipientRole,
        recipientName,
        recipientId,
        residentId,
        messageText: message,
        category,
        location,
        complaintSnapshot,
        trigger,
        attemptNo: guard.attemptNo,
        deferredUntil: guard.deferredUntil,
      });
      return {
        ok: false,
        mocked: Boolean(guard.mocked),
        blocked: true,
        channel: name,
        externalId: null,
        outcome: guard.outcome,
        callStatus: guard.outcome,
        attemptNo: guard.attemptNo,
        deferredUntil: guard.deferredUntil,
      };
    }

    let res;
    try {
      res = await kipps.triggerOutboundCall({
        phone,
        name: recipientName,
        message,
        context: { ...context, channel: name, purpose, attempt_no: guard.attemptNo },
        contactFields: {
          role: recipientRole,
          ...(category ? { category } : {}),
          ...(location ? { location } : {}),
          ...(ticketId ? { last_ticket_id: String(ticketId) } : {}),
        },
      });
    } finally {
      guard.release();
    }

    const finalOutcome = res.outcome || 'requested';
    const finalStatus = res.callStatus || finalOutcome;
    await insertCallLog(db, {
      ticketId,
      phone,
      direction: 'outbound',
      callId: res.callId,
      outcome: finalOutcome,
      callStatus: finalStatus,
      purpose,
      recipientRole,
      recipientName,
      recipientId,
      residentId,
      messageText: message,
      category,
      location,
      complaintSnapshot,
      trigger,
      attemptNo: guard.attemptNo,
    });
    return {
      ok: Boolean(res.ok),
      mocked: Boolean(res.mocked),
      channel: name,
      externalId: res.callId || null,
      outcome: finalOutcome,
      callStatus: finalStatus,
      attemptNo: guard.attemptNo,
    };
  }

  async function notifyTechnicianAssigned({ ticket, technician, resident, trigger = 'agent' }) {
    const availText = ticket.availability ? ` Resident availability: ${ticket.availability}.` : '';
    const message = `Ticket ${ticket.id} (${ticket.priority}): ${ticket.location}, ${ticket.description}.${availText} Aap kab aa sakte hain?`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      recipientRole: 'technician',
      recipientId: technician.id || ticket.assigned_to || null,
      residentId: ticket.resident_id || resident?.id || null,
      purpose: 'technician_assignment',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      ticketId: ticket.id,
      context: {
        event: 'technician_assigned',
        ticket_id: ticket.id,
        category: ticket.category,
        priority: ticket.priority,
        location: ticket.location,
        availability: ticket.availability || '',
        resident_name: resident?.name || '',
      },
    });
  }

  async function notifyResidentScheduled({ ticket, resident, technician, scheduledLabel, trigger = 'agent' }) {
    const day = scheduledLabel?.day || '';
    const time = scheduledLabel?.time || '';
    const message = `Ticket ${ticket.id}: ${technician.name} ${day} ${time} baje aapke room par aayenge, kripya room par rahiye.`;
    return sendNotification({
      phone: resident.phone,
      recipientName: resident.name,
      recipientRole: 'resident',
      recipientId: ticket.resident_id || resident?.id || null,
      residentId: ticket.resident_id || resident?.id || null,
      purpose: 'resident_schedule_notice',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      ticketId: ticket.id,
      context: {
        event: 'ticket_scheduled',
        ticket_id: ticket.id,
        technician_name: technician.name,
        scheduled_for: ticket.scheduled_for ? new Date(ticket.scheduled_for).toISOString() : '',
      },
    });
  }

  async function sendScheduledReminder({ ticket, technician, scheduledLabel, trigger = 'scheduler' }) {
    const when = scheduledLabel?.full || 'jald';
    const message = `Reminder: Ticket ${ticket.id} at ${ticket.location} (${ticket.category}) ${when} scheduled hai. Kripya samay par pahunchein.`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      recipientRole: 'technician',
      recipientId: technician.id || ticket.assigned_to || null,
      residentId: ticket.resident_id || null,
      purpose: 'technician_reminder',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      ticketId: ticket.id,
      context: {
        event: 'scheduled_ticket_reminder',
        ticket_id: ticket.id,
        scheduled_for: ticket.scheduled_for ? new Date(ticket.scheduled_for).toISOString() : '',
      },
    });
  }

  async function sendReminder({ ticket, technician, purpose = 'technician_reminder', trigger = 'scheduler' }) {
    const message = `Reminder: Ticket ${ticket.id} at ${ticket.location} (${ticket.category}) is overdue. Please update status.`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      recipientRole: 'technician',
      recipientId: technician.id || ticket.assigned_to || null,
      residentId: ticket.resident_id || null,
      purpose,
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      ticketId: ticket.id,
      context: { event: purpose === 'technician_voice_fallback' ? 'voice_fallback' : 'ticket_reminder', ticket_id: ticket.id },
    });
  }

  async function notifyEscalation({
    ticket,
    adminPhone,
    adminLabel = 'Chief Warden',
    summary,
    purpose = 'chief_warden_escalation',
    trigger = 'scheduler',
  }) {
    const ticketId = ticket?.id > 0 ? ticket.id : null;
    const message = ticketId
      ? `Escalation alert for ${adminLabel}: Ticket ${ticket.id} (${ticket.priority}) at ${ticket.location}. ${summary || ''}`
      : `Escalation alert for ${adminLabel}: ${summary || 'Caller requested assistance.'}`;
    return sendNotification({
      phone: adminPhone,
      recipientName: adminLabel,
      recipientRole: 'admin',
      residentId: ticket?.resident_id || null,
      purpose,
      priority: ticket?.priority || (purpose === 'safety_alert' ? 'safety' : 'urgent'),
      category: ticket?.category || null,
      location: ticket?.location || null,
      complaintSnapshot: ticket?.description || summary || null,
      trigger,
      message,
      ticketId,
      context: {
        event: purpose === 'safety_alert' ? 'safety_alert' : 'ticket_escalated',
        ticket_id: ticketId,
        priority: ticket?.priority || 'urgent',
        zone: ticket?.zone || '',
      },
    });
  }

  async function notifyRepeatFault({ zone, category, count, windowDays = 30, adminPhone, adminLabel = 'Chief Warden', trigger = 'scheduler' }) {
    const message = `Repeat fault: ${count} ${category} tickets in ${zone} within ${windowDays} days.`;
    return sendNotification({
      phone: adminPhone,
      recipientName: adminLabel,
      recipientRole: 'admin',
      purpose: 'repeat_fault_alert',
      category,
      location: zone,
      complaintSnapshot: message,
      trigger,
      message,
      ticketId: null,
      context: {
        event: 'repeat_fault_alert',
        zone,
        category,
        ticket_count: count,
        window_days: windowDays,
      },
    });
  }

  async function askResidentConfirmation({ ticket, resident, trigger = 'agent' }) {
    const message = `Namaste ${resident.name}. Ticket ${ticket.id} (${ticket.category}) resolved mark hua hai. Kya kaam theek hua? Haan ya nahi boliye.`;
    return sendNotification({
      phone: resident.phone,
      recipientName: resident.name,
      recipientRole: 'resident',
      recipientId: ticket.resident_id || resident?.id || null,
      residentId: ticket.resident_id || resident?.id || null,
      purpose: 'resident_resolution_check',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      ticketId: ticket.id,
      context: { event: 'resident_confirm', ticket_id: ticket.id },
    });
  }

  async function askResidentRating({ ticket, resident, trigger = 'scheduler' }) {
    const message = `Ticket ${ticket.id} band ho gaya hai. Kripya service ko 1 se 5 tak rating dijiye.`;
    return sendNotification({
      phone: resident.phone,
      recipientName: resident.name,
      recipientRole: 'resident',
      recipientId: ticket.resident_id || resident?.id || null,
      residentId: ticket.resident_id || resident?.id || null,
      purpose: 'resident_rating_request',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      ticketId: ticket.id,
      context: { event: 'resident_rating', ticket_id: ticket.id },
    });
  }

  async function askTechnicianVisitCheck({ ticket, technician, scheduledLabel, trigger = 'scheduler' }) {
    const when = scheduledLabel?.full || 'promised time';
    const message = `Ticket ${ticket.id} (${ticket.location}): aapka ${when} ka visit time nikal gaya hai. Kripya batayein kaam hua, chal raha hai, ya attend nahi kar pa rahe?`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      recipientRole: 'technician',
      recipientId: technician.id || ticket.assigned_to || null,
      residentId: ticket.resident_id || null,
      purpose: 'technician_visit_check',
      priority: ticket.priority || 'normal',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      ticketId: ticket.id,
      context: { event: 'technician_visit_check', ticket_id: ticket.id },
    });
  }

  async function notifyTechnicianReopened({ ticket, technician, resident, trigger = 'agent' }) {
    const message = `Ticket ${ticket.id} reopen hua hai (${ticket.location}): ${ticket.description}. Resident ne kaha kaam theek nahi hua. Aap kab tak dobara aa sakte hain?`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      recipientRole: 'technician',
      recipientId: technician.id || ticket.assigned_to || null,
      residentId: ticket.resident_id || resident?.id || null,
      purpose: 'technician_reopen',
      priority: ticket.priority || 'urgent',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      ticketId: ticket.id,
      context: { event: 'technician_reopen', ticket_id: ticket.id },
    });
  }

  return {
    name,
    sendNotification,
    notifyTechnicianAssigned,
    notifyResidentScheduled,
    sendScheduledReminder,
    sendReminder,
    askTechnicianVisitCheck,
    notifyTechnicianReopened,
    notifyEscalation,
    notifyRepeatFault,
    askResidentConfirmation,
    askResidentRating,
  };
}

module.exports = { createVoiceChannel, ...createVoiceChannel() };
