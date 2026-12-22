/**
 * Voice channel adapter (primary channel for FixMate demo).
 * Shares identical interface with channels/whatsapp.js.
 *
 * Uses kipps.triggerOutboundCall() which honors MOCK_CALLS=true|false
 * (real outbound calls go through POST /campaign/webhook/{campaign_uuid}/inbound/).
 */

const defaultKipps = require('../kipps');
const defaultDb = require('../../db');

function createVoiceChannel({ kipps = defaultKipps, db = defaultDb } = {}) {
  const name = 'voice';

  async function logCall(ticketId, phone, direction, callId, outcome) {
    if (!db || typeof db.query !== 'function') return;
    try {
      await db.query(
        'INSERT INTO call_logs (ticket_id, phone, direction, kipps_call_id, outcome) VALUES (?, ?, ?, ?, ?)',
        [ticketId || null, phone, direction, callId || null, outcome || 'unknown']
      );
    } catch {
      // Never break ticket flow if call_logs insert fails
    }
  }

  async function sendNotification({ phone, recipientName = '', message, context = {}, ticketId = null }) {
    const res = await kipps.triggerOutboundCall({
      phone,
      name: recipientName,
      message,
      context: { ...context, channel: name },
    });
    await logCall(ticketId, phone, 'outbound', res.callId, res.outcome);
    return {
      ok: Boolean(res.ok),
      mocked: Boolean(res.mocked),
      channel: name,
      externalId: res.callId || null,
      outcome: res.outcome,
    };
  }

  async function notifyTechnicianAssigned({ ticket, technician, resident }) {
    const availText = ticket.availability ? ` Resident availability: ${ticket.availability}.` : '';
    const message = `Ticket ${ticket.id} (${ticket.priority}): ${ticket.location}, ${ticket.description}.${availText} Aap kab aa sakte hain?`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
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

  async function notifyResidentScheduled({ ticket, resident, technician, scheduledLabel }) {
    const day = scheduledLabel?.day || '';
    const time = scheduledLabel?.time || '';
    const message = `Ticket ${ticket.id}: ${technician.name} ${day} ${time} baje aapke room par aayenge, kripya room par rahiye.`;
    return sendNotification({
      phone: resident.phone,
      recipientName: resident.name,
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

  async function sendScheduledReminder({ ticket, technician, scheduledLabel }) {
    const when = scheduledLabel?.full || 'jald';
    const message = `Reminder: Ticket ${ticket.id} at ${ticket.location} (${ticket.category}) ${when} scheduled hai. Kripya samay par pahunchein.`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      message,
      ticketId: ticket.id,
      context: {
        event: 'scheduled_ticket_reminder',
        ticket_id: ticket.id,
        scheduled_for: ticket.scheduled_for ? new Date(ticket.scheduled_for).toISOString() : '',
      },
    });
  }

  async function sendReminder({ ticket, technician }) {
    const message = `Reminder: Ticket ${ticket.id} at ${ticket.location} (${ticket.category}) is overdue. Please update status.`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      message,
      ticketId: ticket.id,
      context: { event: 'ticket_reminder', ticket_id: ticket.id },
    });
  }

  async function notifyEscalation({ ticket, adminPhone, adminLabel = 'Chief Warden', summary }) {
    const message = `Escalation alert for ${adminLabel}: Ticket ${ticket.id} (${ticket.priority}) at ${ticket.location}. ${summary || ''}`;
    return sendNotification({
      phone: adminPhone,
      recipientName: adminLabel,
      message,
      ticketId: ticket.id,
      context: {
        event: 'ticket_escalated',
        ticket_id: ticket.id,
        priority: ticket.priority,
        zone: ticket.zone,
      },
    });
  }

  async function notifyRepeatFault({ zone, category, count, windowDays = 30, adminPhone, adminLabel = 'Chief Warden' }) {
    const message = `Repeat fault: ${count} ${category} tickets in ${zone} within ${windowDays} days.`;
    return sendNotification({
      phone: adminPhone,
      recipientName: adminLabel,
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

  async function askResidentConfirmation({ ticket, resident }) {
    const message = `Namaste ${resident.name}. Ticket ${ticket.id} (${ticket.category}) resolved mark hua hai. Kya kaam theek hua? Haan ya nahi boliye.`;
    return sendNotification({
      phone: resident.phone,
      recipientName: resident.name,
      message,
      ticketId: ticket.id,
      context: { event: 'resident_confirm', ticket_id: ticket.id },
    });
  }

  async function askResidentRating({ ticket, resident }) {
    const message = `Ticket ${ticket.id} band ho gaya hai. Kripya service ko 1 se 5 tak rating dijiye.`;
    return sendNotification({
      phone: resident.phone,
      recipientName: resident.name,
      message,
      ticketId: ticket.id,
      context: { event: 'resident_rating', ticket_id: ticket.id },
    });
  }

  return {
    name,
    sendNotification,
    notifyTechnicianAssigned,
    notifyResidentScheduled,
    sendScheduledReminder,
    sendReminder,
    notifyEscalation,
    notifyRepeatFault,
    askResidentConfirmation,
    askResidentRating,
  };
}

module.exports = { createVoiceChannel, ...createVoiceChannel() };
