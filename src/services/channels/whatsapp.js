/**
 * WhatsApp channel adapter (template-based, behind ACTIVE_CHANNEL=whatsapp).
 * Shares identical interface with channels/voice.js.
 *
 * Uses kipps.sendWhatsAppTemplate() strictly from docs/kipps-notes.md.
 * Safe when Meta display-name approval is pending (error 131037) or MOCK_CALLS=true.
 */

const defaultKipps = require('../kipps');
const defaultDb = require('../../db');

function createWhatsAppChannel({ kipps = defaultKipps, db = defaultDb } = {}) {
  const name = 'whatsapp';

  async function logDispatch(ticketId, phone, messageId, outcome) {
    if (!db || typeof db.query !== 'function') return;
    try {
      await db.query(
        'INSERT INTO call_logs (ticket_id, phone, direction, kipps_call_id, outcome) VALUES (?, ?, ?, ?, ?)',
        [ticketId || null, phone, 'outbound', messageId || null, `wa:${outcome || 'unknown'}`]
      );
    } catch {
      // Non-fatal
    }
  }

  async function sendNotification({
    phone,
    message,
    templateName = 'fixmate_notification',
    templateParams = null,
    context = {},
    ticketId = null,
  }) {
    const params = templateParams || { body_1: String(message || '').slice(0, 500), ...context };
    const res = await kipps.sendWhatsAppTemplate({
      to: phone,
      templateName,
      parameters: params,
    });
    await logDispatch(ticketId, phone, res.messageId, res.outcome);
    return {
      ok: Boolean(res.ok),
      mocked: Boolean(res.mocked),
      channel: name,
      externalId: res.messageId || null,
      outcome: res.outcome,
    };
  }

  async function notifyTechnicianAssigned({ ticket, technician }) {
    const availText = ticket.availability ? ` Resident availability: ${ticket.availability}.` : '';
    const message = `Ticket ${ticket.id} (${ticket.priority}): ${ticket.location}, ${ticket.description}.${availText} Aap kab aa sakte hain?`;
    return sendNotification({
      phone: technician.phone,
      message,
      templateName: 'fixmate_tech_assigned',
      templateParams: {
        ticket_id: String(ticket.id),
        priority: ticket.priority,
        location: ticket.location,
        description: ticket.description,
        availability: ticket.availability || '',
      },
      ticketId: ticket.id,
    });
  }

  async function notifyResidentScheduled({ ticket, resident, technician, scheduledLabel }) {
    const day = scheduledLabel?.day || '';
    const time = scheduledLabel?.time || '';
    const message = `Ticket ${ticket.id}: ${technician.name} ${day} ${time} baje aapke room par aayenge, kripya room par rahiye.`;
    return sendNotification({
      phone: resident.phone,
      message,
      templateName: 'fixmate_ticket_scheduled',
      templateParams: {
        ticket_id: String(ticket.id),
        technician_name: technician.name,
        day,
        time,
      },
      ticketId: ticket.id,
    });
  }

  async function sendScheduledReminder({ ticket, technician, scheduledLabel }) {
    const when = scheduledLabel?.full || 'soon';
    const message = `Reminder: Ticket ${ticket.id} at ${ticket.location} (${ticket.category}) is scheduled for ${when}.`;
    return sendNotification({
      phone: technician.phone,
      message,
      templateName: 'fixmate_scheduled_reminder',
      templateParams: { ticket_id: String(ticket.id), location: ticket.location, when },
      ticketId: ticket.id,
    });
  }

  async function sendReminder({ ticket, technician }) {
    const message = `Reminder: Ticket ${ticket.id} at ${ticket.location} (${ticket.category}) is overdue.`;
    return sendNotification({
      phone: technician.phone,
      message,
      templateName: 'fixmate_tech_reminder',
      templateParams: { ticket_id: String(ticket.id), location: ticket.location },
      ticketId: ticket.id,
    });
  }

  async function notifyEscalation({ ticket, adminPhone, adminLabel = 'Chief Warden', summary }) {
    const message = `Escalation (${adminLabel}): Ticket ${ticket.id} (${ticket.priority}) at ${ticket.location}. ${summary || ''}`;
    return sendNotification({
      phone: adminPhone,
      message,
      templateName: 'fixmate_escalation',
      templateParams: { ticket_id: String(ticket.id), priority: ticket.priority, summary: String(summary || '') },
      ticketId: ticket.id,
    });
  }

  async function notifyRepeatFault({ zone, category, count, windowDays = 30, adminPhone }) {
    const message = `Repeat fault: ${count} ${category} tickets in ${zone} within ${windowDays} days.`;
    return sendNotification({
      phone: adminPhone,
      message,
      templateName: 'fixmate_repeat_fault',
      templateParams: {
        zone,
        category,
        ticket_count: String(count),
        window_days: String(windowDays),
      },
      ticketId: null,
    });
  }

  async function askResidentConfirmation({ ticket, resident }) {
    const message = `Ticket ${ticket.id} marked resolved. Was it fixed? Reply HAAN or NAHI.`;
    return sendNotification({
      phone: resident.phone,
      message,
      templateName: 'fixmate_confirm_resolution',
      templateParams: { ticket_id: String(ticket.id), name: resident.name },
      ticketId: ticket.id,
    });
  }

  async function askResidentRating({ ticket, resident }) {
    const message = `Ticket ${ticket.id} closed. Rate our service from 1 to 5.`;
    return sendNotification({
      phone: resident.phone,
      message,
      templateName: 'fixmate_rating_prompt',
      templateParams: { ticket_id: String(ticket.id), name: resident.name },
      ticketId: ticket.id,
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

module.exports = { createWhatsAppChannel, ...createWhatsAppChannel() };
