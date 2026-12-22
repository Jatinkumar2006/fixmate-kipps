const express = require('express');
const db = require('../db');
const regService = require('../services/registration');
const { registerLimiter } = require('../middleware/rateLimit');
const { getPropertyFieldLabels } = require('../utils/rules');
const { AppError } = require('../middleware/errors');

const router = express.Router();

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
 * Pre-fill resident details when identifier matches the official roster.
 * Never exposes any phone numbers.
 */
router.post('/roster/lookup', registerLimiter, async (req, res, next) => {
  try {
    const propertyId = Number(req.body?.property_id);
    const identifier = req.body?.identifier;
    if (!Number.isInteger(propertyId) || propertyId <= 0 || typeof identifier !== 'string' || !identifier.trim() || identifier.length > 64) {
      throw new AppError(400, 'Valid property_id and identifier are required');
    }
    const entry = await regService.lookupRoster(propertyId, identifier);
    if (!entry) {
      return res.json({ match: false, entry: null });
    }
    return res.json({
      match: true,
      entry: {
        identifier: entry.identifier,
        name: entry.name,
        email: entry.email || null,
        block_or_building: entry.block_or_building,
        room_or_flat: entry.room_or_flat,
        zone: entry.zone,
        department_or_year: entry.department_or_year,
      },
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
