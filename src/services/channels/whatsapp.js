/**
 * WhatsApp channel adapter (template-based, behind ACTIVE_CHANNEL=whatsapp).
 * Shares identical interface with channels/voice.js.
 *
 * Uses kipps.sendWhatsAppTemplate() strictly from docs/kipps-notes.md.
 * Safe when Meta display-name approval is pending (error 131037) or MOCK_CALLS=true.
 */

const defaultKipps = require('../kipps');
const defaultDb = require('../../db');
const { insertCallLog } = require('../../utils/callLogs');

function createWhatsAppChannel({ kipps = defaultKipps, db = defaultDb } = {}) {
  const name = 'whatsapp';

  async function sendNotification({
    phone,
    recipientName = '',
    recipientRole = 'other',
    recipientId = null,
    residentId = null,
    purpose = 'other',
    category = null,
    location = null,
    complaintSnapshot = null,
    trigger = 'system',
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
    await insertCallLog(db, {
      ticketId,
      phone,
      direction: 'outbound',
      callId: res.messageId,
      outcome: `wa:${res.outcome || 'unknown'}`,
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
    });
    return {
      ok: Boolean(res.ok),
      mocked: Boolean(res.mocked),
      channel: name,
      externalId: res.messageId || null,
      outcome: res.outcome,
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

  async function sendScheduledReminder({ ticket, technician, scheduledLabel, trigger = 'scheduler' }) {
    const when = scheduledLabel?.full || 'soon';
    const message = `Reminder: Ticket ${ticket.id} at ${ticket.location} (${ticket.category}) is scheduled for ${when}.`;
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
      templateName: 'fixmate_scheduled_reminder',
      templateParams: { ticket_id: String(ticket.id), location: ticket.location, when },
      ticketId: ticket.id,
    });
  }

  async function sendReminder({ ticket, technician, purpose = 'technician_reminder', trigger = 'scheduler' }) {
    const message = `Reminder: Ticket ${ticket.id} at ${ticket.location} (${ticket.category}) is overdue.`;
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
      templateName: 'fixmate_tech_reminder',
      templateParams: { ticket_id: String(ticket.id), location: ticket.location },
      ticketId: ticket.id,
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
      ? `Escalation (${adminLabel}): Ticket ${ticket.id} (${ticket.priority}) at ${ticket.location}. ${summary || ''}`
      : `Escalation (${adminLabel}): ${summary || 'Caller requested assistance.'}`;
    return sendNotification({
      phone: adminPhone,
      recipientName: adminLabel,
      recipientRole: 'admin',
      residentId: ticket?.resident_id || null,
      purpose,
      category: ticket?.category || null,
      location: ticket?.location || null,
      complaintSnapshot: ticket?.description || summary || null,
      trigger,
      message,
      templateName: 'fixmate_escalation',
      templateParams: { ticket_id: String(ticketId || ''), priority: ticket?.priority || 'urgent', summary: String(summary || '') },
      ticketId,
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

  async function askResidentConfirmation({ ticket, resident, trigger = 'agent' }) {
    const message = `Ticket ${ticket.id} marked resolved. Was it fixed? Reply HAAN or NAHI.`;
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
      templateName: 'fixmate_confirm_resolution',
      templateParams: { ticket_id: String(ticket.id), name: resident.name },
      ticketId: ticket.id,
    });
  }

  async function askResidentRating({ ticket, resident, trigger = 'scheduler' }) {
    const message = `Ticket ${ticket.id} closed. Rate our service from 1 to 5.`;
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
      templateName: 'fixmate_rating_prompt',
      templateParams: { ticket_id: String(ticket.id), name: resident.name },
      ticketId: ticket.id,
    });
  }

  async function askTechnicianVisitCheck({ ticket, technician, scheduledLabel, trigger = 'scheduler' }) {
    const when = scheduledLabel?.full || 'scheduled time';
    const message = `Ticket ${ticket.id} (${ticket.location}): visit slot ${when} has passed. Please update status.`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      recipientRole: 'technician',
      recipientId: technician.id || ticket.assigned_to || null,
      residentId: ticket.resident_id || null,
      purpose: 'technician_visit_check',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      templateName: 'fixmate_tech_visit_check',
      templateParams: { ticket_id: String(ticket.id), location: ticket.location, when },
      ticketId: ticket.id,
    });
  }

  async function notifyTechnicianReopened({ ticket, technician, resident, trigger = 'agent' }) {
    const message = `Ticket ${ticket.id} reopened (${ticket.location}): ${ticket.description}. Please share a new visit time.`;
    return sendNotification({
      phone: technician.phone,
      recipientName: technician.name,
      recipientRole: 'technician',
      recipientId: technician.id || ticket.assigned_to || null,
      residentId: ticket.resident_id || resident?.id || null,
      purpose: 'technician_reopen',
      category: ticket.category || null,
      location: ticket.location || null,
      complaintSnapshot: ticket.description || null,
      trigger,
      message,
      templateName: 'fixmate_tech_reopen',
      templateParams: { ticket_id: String(ticket.id), location: ticket.location, description: ticket.description },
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
    askTechnicianVisitCheck,
    notifyTechnicianReopened,
    notifyEscalation,
    notifyRepeatFault,
    askResidentConfirmation,
    askResidentRating,
  };
}

module.exports = { createWhatsAppChannel, ...createWhatsAppChannel() };
