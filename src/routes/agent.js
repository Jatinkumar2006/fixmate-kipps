/**
 * Agent webhook/tool endpoints called by the Kipps Voicebot / WhatsApp agent.
 * Protected by constant-time `x-api-key` verification (`requireAgentKey`).
 */

const express = require('express');
const { requireAgentKey, requireAgentKeyOrQueryKey } = require('../middleware/auth');
const { selfRegisterLimiter } = require('../middleware/rateLimit');
const { AppError } = require('../middleware/errors');
const { CATEGORIES, PRIORITIES } = require('../utils/rules');
const ticketService = require('../services/tickets');

const router = express.Router();

function requireObjectBody(req) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    throw new AppError(400, 'Request body must be a JSON object', 'INVALID_BODY');
  }
  return req.body;
}

function readPhone(body) {
  const raw = body.phone ?? body.caller_number ?? body.phone_number ?? '';
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new AppError(400, 'Invalid phone type', 'INVALID_PHONE');
  }
  const s = String(raw).trim();
  if (s.length > 30) {
    throw new AppError(400, 'Phone number is too long', 'INVALID_PHONE');
  }
  return s;
}

function readIdentifier(body) {
  const raw = body.identifier ?? body.roll_number ?? body.flat_number ?? null;
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new AppError(400, 'Invalid identifier type', 'INVALID_IDENTIFIER');
  }
  const s = String(raw).trim();
  if (s.length > 64) {
    throw new AppError(400, 'Identifier is too long', 'INVALID_IDENTIFIER');
  }
  return s || null;
}

router.post('/get_context', requireAgentKey, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    const result = await ticketService.getContext(readPhone(body), {
      identifier: readIdentifier(body),
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/create_ticket', requireAgentKey, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    const rawDesc = body.description ?? body.complaint ?? body.issue ?? '';
    if (typeof rawDesc !== 'string') {
      throw new AppError(400, 'Complaint description must be a string', 'INVALID_DESCRIPTION');
    }
    if (rawDesc.length > 1000) {
      throw new AppError(400, 'Complaint description exceeds 1000 characters', 'DESCRIPTION_TOO_LONG');
    }
    const category = body.category ? String(body.category).trim().toLowerCase() : null;
    if (category && !CATEGORIES.includes(category)) {
      throw new AppError(400, `Invalid category. Allowed: ${CATEGORIES.join(', ')}`, 'INVALID_CATEGORY');
    }
    const priority = body.priority ? String(body.priority).trim().toLowerCase() : null;
    if (priority && !PRIORITIES.includes(priority)) {
      throw new AppError(400, `Invalid priority. Allowed: ${PRIORITIES.join(', ')}`, 'INVALID_PRIORITY');
    }

    const rawAvail = body.availability ?? null;
    if (rawAvail !== null && rawAvail !== undefined && typeof rawAvail !== 'string') {
      throw new AppError(400, 'availability must be a string', 'INVALID_AVAILABILITY');
    }
    if (typeof rawAvail === 'string' && rawAvail.length > 200) {
      throw new AppError(400, 'availability exceeds 200 characters', 'AVAILABILITY_TOO_LONG');
    }

    const result = await ticketService.createTicket({
      phone: readPhone(body),
      identifier: readIdentifier(body),
      description: rawDesc,
      availability: typeof rawAvail === 'string' ? rawAvail.trim() || null : null,
      category,
      priority,
      location: typeof body.location === 'string' ? body.location.slice(0, 120) : null,
      zone: typeof body.zone === 'string' ? body.zone.slice(0, 80) : null,
      channel: typeof body.channel === 'string' ? body.channel.trim().toLowerCase() : null,
      callId: body.call_id || body.phone_call_id || null,
    });
    return res.status(result.created ? 201 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/get_ticket_status', requireAgentKey, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    const ticketId = body.ticket_id ?? body.id ?? null;
    const result = await ticketService.getTicketStatus({ phone: readPhone(body), ticketId });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/update_ticket', requireAgentKey, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    if (body.cannot_attend !== undefined && body.cannot_attend !== null && typeof body.cannot_attend !== 'boolean') {
      throw new AppError(400, 'cannot_attend must be a boolean (true or false)', 'INVALID_CANNOT_ATTEND');
    }
    const result = await ticketService.updateTicket({
      phone: readPhone(body),
      ticketId: body.ticket_id ?? body.id,
      status: body.status,
      scheduledFor: body.scheduled_for ?? null,
      cannotAttend: body.cannot_attend === true,
      note: typeof body.note === 'string' ? body.note.slice(0, 300) : '',
    });
    return res.status(result.allowed === false ? 403 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/set_availability', requireAgentKey, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    const rawAvail = body.availability ?? null;
    const rawReason = body.not_available_reason ?? null;
    if (rawAvail !== null && typeof rawAvail !== 'string') {
      throw new AppError(400, 'availability must be a string', 'INVALID_AVAILABILITY');
    }
    if (rawReason !== null && typeof rawReason !== 'string') {
      throw new AppError(400, 'not_available_reason must be a string', 'INVALID_REASON');
    }
    const result = await ticketService.setAvailability({
      phone: readPhone(body),
      ticketId: body.ticket_id ?? body.id,
      availability: rawAvail ? rawAvail.slice(0, 200) : null,
      notAvailableReason: rawReason ? rawReason.slice(0, 200) : null,
    });
    return res.status(result.allowed === false ? 403 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/confirm_ticket', requireAgentKey, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    if (body.confirmed !== undefined && body.confirmed !== null && typeof body.confirmed !== 'boolean') {
      throw new AppError(400, 'confirmed must be a boolean (true or false)', 'INVALID_CONFIRMED');
    }
    const result = await ticketService.confirmTicket({
      phone: readPhone(body),
      ticketId: body.ticket_id ?? body.id,
      confirmed: body.confirmed !== undefined ? body.confirmed : null,
      rating: body.rating !== undefined ? body.rating : null,
      note: typeof body.note === 'string' ? body.note.slice(0, 300) : '',
    });
    return res.status(result.allowed === false ? 403 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/escalate_ticket', requireAgentKey, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    const result = await ticketService.escalateTicket({
      phone: readPhone(body),
      ticketId: body.ticket_id ?? body.id ?? null,
      reason: typeof body.reason === 'string' ? body.reason.slice(0, 250) : 'manual_escalation',
    });
    return res.status(result.allowed === false ? 403 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * Plain-JSON post-call webhook fallback for Voicebot.webhook_url.
 * Accepts EITHER `x-api-key` header OR `?key=` query parameter (constant-time compare, never logged).
 * Creates a ticket from transcript_summary / summary / call_transcript (idempotent on call_id).
 */
router.post('/post_call_webhook', requireAgentKeyOrQueryKey, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    const result = await ticketService.handlePostCallWebhook(body);
    return res.status(result.created ? 201 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * Voice self-registration for unknown callers.
 * Rate-limited to 5 requests per phone per hour. Never auto-approves.
 */
router.post('/request_registration', requireAgentKey, selfRegisterLimiter, async (req, res, next) => {
  try {
    const body = requireObjectBody(req);
    const rawName = body.name ?? body.full_name ?? null;
    if (rawName !== null && rawName !== undefined && typeof rawName !== 'string') {
      throw new AppError(400, 'name must be a string', 'INVALID_NAME');
    }
    if (typeof rawName === 'string' && rawName.length > 120) {
      throw new AppError(400, 'name is too long', 'INVALID_NAME');
    }
    const result = await ticketService.requestRegistration({
      phone: readPhone(body),
      identifier: readIdentifier(body),
      name: typeof rawName === 'string' ? rawName.trim() : null,
    });
    const status = result.created ? 201 : (result.duplicate ? 409 : (result.ok ? 200 : 400));
    return res.status(status).json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
