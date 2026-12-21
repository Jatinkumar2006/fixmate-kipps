const crypto = require('crypto');

/**
 * Normalize an Indian (or E.164) phone number to strict E.164 format (+91XXXXXXXXXX for 10-digit Indian numbers).
 * Returns null if invalid.
 */
function normalizePhone(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  // Strip spaces, dashes, parentheses, dots
  const cleaned = raw.replace(/[\s\-().]/g, '');

  // Already +91 followed by 10 digits (mobile starting 6-9)
  if (/^\+91[6-9]\d{9}$/.test(cleaned)) {
    return cleaned;
  }

  // 0091 prefix
  if (/^0091[6-9]\d{9}$/.test(cleaned)) {
    return `+${cleaned.slice(2)}`;
  }

  // 91 prefix (12 digits total)
  if (/^91[6-9]\d{9}$/.test(cleaned)) {
    return `+${cleaned}`;
  }

  // Leading 0 (11 digits total)
  if (/^0[6-9]\d{9}$/.test(cleaned)) {
    return `+91${cleaned.slice(1)}`;
  }

  // Bare 10-digit Indian mobile number
  if (/^[6-9]\d{9}$/.test(cleaned)) {
    return `+91${cleaned}`;
  }

  // Allow valid generic E.164 international numbers (+ followed by 8-15 digits)
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return cleaned;
  }

  return null;
}

/**
 * Salted SHA-256 hash of a normalized phone number for guardian_phone_hashes.
 * Raw guardian phone numbers are NEVER stored in the database.
 */
function hashGuardianPhone(phone, salt) {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  const effectiveSalt = salt || process.env.GUARDIAN_HASH_SALT || 'dev-only-guardian-salt-change-me';
  return crypto
    .createHmac('sha256', effectiveSalt)
    .update(normalized)
    .digest('hex');
}

/**
 * Mask a phone number for safe logs (e.g. +91XXXXXX3210).
 */
function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 6) return '***';
  return `${s.slice(0, 3)}XXXXXX${s.slice(-4)}`;
}

module.exports = { normalizePhone, hashGuardianPhone, maskPhone };
