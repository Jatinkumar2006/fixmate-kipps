const rateLimit = require('express-rate-limit');
const { normalizePhone } = require('../utils/phone');

const isTest = process.env.NODE_ENV === 'test';

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 10000 : 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
});

const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 1000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many registration attempts. Please try again later.' },
});

// Strict per-IP rate limit for unauthenticated roster ID verification
function createRosterLookupLimiter({ max = 15, windowMs = 15 * 60 * 1000 } = {}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many ID verification attempts. Please try again later.' },
  });
}

const rosterLookupLimiter = createRosterLookupLimiter({
  max: isTest ? 1000 : 15,
  windowMs: 15 * 60 * 1000,
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 1000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please wait and try again.' },
});

function createSelfRegisterLimiter({ max = 5, windowMs = 60 * 60 * 1000 } = {}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const raw = req.body?.phone ?? req.body?.caller_number ?? req.body?.phone_number ?? '';
      const norm = normalizePhone(raw);
      return norm ? `phone:${norm}` : `ip:${req.ip || 'unknown'}`;
    },
    message: {
      ok: false,
      created: false,
      error: 'Too many registration requests for this phone number. Please try again after an hour.',
      message: 'Is number se bahut baar registration request bheji gayi hai. Kripya thodi der baad try kijiye.',
    },
  });
}

// 5 self-registration requests per phone per hour
const selfRegisterLimiter = createSelfRegisterLimiter({
  max: isTest ? 1000 : 5,
  windowMs: 60 * 60 * 1000,
});

module.exports = {
  apiLimiter,
  registerLimiter,
  rosterLookupLimiter,
  createRosterLookupLimiter,
  loginLimiter,
  selfRegisterLimiter,
  createSelfRegisterLimiter,
};
