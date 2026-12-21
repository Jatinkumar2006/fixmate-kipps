const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { normalizePhone } = require('../utils/phone');
const { loginLimiter } = require('../middleware/rateLimit');
const { AppError } = require('../middleware/errors');
const { writeAuditLog } = require('../services/audit');

const router = express.Router();

/**
 * POST /api/auth/login
 * Accepts { identifier (phone or email), password } (also accepts { email } or { phone }).
 */
router.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const rawId = req.body?.identifier || req.body?.email || req.body?.phone || '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (typeof rawId !== 'string' || !rawId.trim() || !password) {
      throw new AppError(400, 'Phone/email and password are required');
    }
    if (rawId.length > 160 || password.length > 200) {
      throw new AppError(400, 'Invalid credentials format');
    }

    const trimmed = String(rawId).trim();
    const isEmail = trimmed.includes('@');
    let rows;

    if (isEmail) {
      rows = await db.query(
        `SELECT u.id, u.property_id, u.role, u.name, u.phone, u.email, u.password_hash, u.status,
                p.name AS property_name, p.type AS property_type, p.admin_label
         FROM users u
         JOIN properties p ON p.id = u.property_id
         WHERE LOWER(u.email) = LOWER(?)
         LIMIT 1`,
        [trimmed]
      );
    } else {
      const phone = normalizePhone(trimmed);
      if (!phone) throw new AppError(401, 'Invalid credentials');
      rows = await db.query(
        `SELECT u.id, u.property_id, u.role, u.name, u.phone, u.email, u.password_hash, u.status,
                p.name AS property_name, p.type AS property_type, p.admin_label
         FROM users u
         JOIN properties p ON p.id = u.property_id
         WHERE u.phone = ?
         LIMIT 1`,
        [phone]
      );
    }

    const user = rows[0];
    if (!user || user.status !== 'active' || !user.password_hash) {
      throw new AppError(401, 'Invalid credentials');
    }

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      throw new AppError(401, 'Invalid credentials');
    }

    const sessionUser = {
      id: user.id,
      property_id: user.property_id,
      property_name: user.property_name,
      property_type: user.property_type,
      admin_label: user.admin_label,
      role: user.role,
      name: user.name,
      phone: user.phone,
      email: user.email,
    };

    req.session.regenerate(async (err) => {
      if (err) return next(err);
      req.session.user = sessionUser;
      try {
        await writeAuditLog(db, { actorId: user.id, action: 'auth.login', target: `role:${user.role}` });
      } catch {
        // Non-fatal
      }
      return res.json({ user: sessionUser });
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', (req, res, next) => {
  if (!req.session) return res.json({ ok: true });
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('fixmate.sid');
    return res.json({ ok: true });
  });
});

router.get('/me', (req, res) => {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  return res.json({ user: req.session.user });
});

module.exports = router;
