/**
 * Agent webhook/tool endpoints called by the Kipps Voicebot / WhatsApp agent.
 * Protected by constant-time `x-api-key` verification (`requireAgentKey`).
 */

const express = require('express');
const { requireAgentKey } = require('../middleware/auth');
const ticketService = require('../services/tickets');

const router = express.Router();

router.use(requireAgentKey);

router.post('/get_context', async (req, res, next) => {
  try {
    const phone = req.body?.phone || req.body?.caller_number || req.body?.phone_number;
    const result = await ticketService.getContext(phone);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/create_ticket', async (req, res, next) => {
  try {
    const phone = req.body?.phone || req.body?.caller_number || req.body?.phone_number;
    const result = await ticketService.createTicket({
      phone,
      description: req.body?.description || req.body?.complaint || req.body?.issue,
      category: req.body?.category || null,
      priority: req.body?.priority || null,
      location: req.body?.location || null,
      zone: req.body?.zone || null,
      channel: req.body?.channel || null,
      callId: req.body?.call_id || req.body?.phone_call_id || null,
    });
    return res.status(result.created ? 201 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/get_ticket_status', async (req, res, next) => {
  try {
    const phone = req.body?.phone || req.body?.caller_number || req.body?.phone_number;
    const ticketId = req.body?.ticket_id || req.body?.id || null;
    const result = await ticketService.getTicketStatus({ phone, ticketId });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/update_ticket', async (req, res, next) => {
  try {
    const phone = req.body?.phone || req.body?.caller_number || req.body?.phone_number;
    const result = await ticketService.updateTicket({
      phone,
      ticketId: req.body?.ticket_id || req.body?.id,
      status: req.body?.status,
      note: req.body?.note || '',
    });
    return res.status(result.allowed === false ? 403 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/confirm_ticket', async (req, res, next) => {
  try {
    const phone = req.body?.phone || req.body?.caller_number || req.body?.phone_number;
    const result = await ticketService.confirmTicket({
      phone,
      ticketId: req.body?.ticket_id || req.body?.id,
      confirmed: req.body?.confirmed !== undefined ? req.body.confirmed : null,
      rating: req.body?.rating !== undefined ? req.body.rating : null,
      note: req.body?.note || '',
    });
    return res.status(result.allowed === false ? 403 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/escalate_ticket', async (req, res, next) => {
  try {
    const phone = req.body?.phone || req.body?.caller_number || req.body?.phone_number;
    const result = await ticketService.escalateTicket({
      phone,
      ticketId: req.body?.ticket_id || req.body?.id || null,
      reason: req.body?.reason || 'manual_escalation',
    });
    return res.status(result.allowed === false ? 403 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * Plain-JSON post-call webhook fallback for Voicebot.webhook_url.
 * Creates a ticket from transcript_summary / summary / call_transcript (idempotent on call_id).
 */
router.post('/post_call_webhook', async (req, res, next) => {
  try {
    const result = await ticketService.handlePostCallWebhook(req.body || {});
    return res.status(result.created ? 201 : 200).json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
