const express = require('express');
const db = require('../db');
const { config } = require('../config');
const regService = require('../services/registration');
const { registerLimiter, rosterLookupLimiter } = require('../middleware/rateLimit');
const { getPropertyFieldLabels } = require('../utils/rules');
const { AppError } = require('../middleware/errors');

const router = express.Router();

/**
 * Mask a student's full name for unauthenticated ID verification:
 * "Aarav Sharma" -> "Aarav S.", "Harshvardhan" -> "Harshvardhan".
 */
function maskDisplayName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/**
 * GET /api/config/public
 * Non-secret public UI configuration (e.g. optional hostel voice number).
 */
router.get('/config/public', (req, res) => {
  return res.json({
    public_voice_number: config.publicVoiceNumber || null,
  });
});

/**
 * GET /api/properties
 * Public list of properties for the /register dropdown (no admin phones exposed).
 */
router.get('/properties', async (req, res, next) => {
  try {
    const rows = await db.query(
      'SELECT id, name, type, admin_label FROM properties ORDER BY id ASC'
    );
    const enriched = rows.map((p) => ({
      ...p,
      labels: getPropertyFieldLabels(p.type),
    }));
    return res.json({ properties: enriched });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/roster/lookup
 * Privacy-safe unauthenticated ID verification:
 * Confirms only whether the identifier exists in the roster and returns a masked name
 * (first name + surname initial). NEVER exposes email, phone, room, block, or full name.
 * Rate-limited per IP.
 */
router.post('/roster/lookup', rosterLookupLimiter, async (req, res, next) => {
  try {
    const propertyId = Number(req.body?.property_id);
    const identifier = req.body?.identifier;
    if (!Number.isInteger(propertyId) || propertyId <= 0 || typeof identifier !== 'string' || !identifier.trim() || identifier.length > 64) {
      throw new AppError(400, 'Valid property_id and identifier are required');
    }
    const entry = await regService.lookupRoster(propertyId, identifier);
    if (!entry) {
      return res.json({ match: false, identifier: identifier.trim().toUpperCase(), masked_name: null });
    }
    return res.json({
      match: true,
      identifier: entry.identifier,
      masked_name: maskDisplayName(entry.name),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/register
 * Resident registration with E.164 normalization, duplicate check, guardian hash block, and roster match.
 */
router.post('/register', registerLimiter, async (req, res, next) => {
  try {
    const created = await regService.registerResident(req.body || {});
    return res.status(201).json(created);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
module.exports.maskDisplayName = maskDisplayName;
