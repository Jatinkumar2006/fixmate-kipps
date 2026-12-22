const crypto = require('crypto');
const { config } = require('../config');

/**
 * Constant-time API key comparison to prevent timing attacks.
 */
function timingSafeMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!expected.length || !provided.length) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Still perform a dummy compare so lengths don't short-circuit immediately
    const dummy = Buffer.alloc(b.length);
    crypto.timingSafeEqual(dummy, b);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.user = req.session.user;
  return next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.session || !req.session.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!roles.includes(req.session.user.role)) {
      return res.status(403).json({ error: 'Forbidden: insufficient role' });
    }
    req.user = req.session.user;
    return next();
  };
}

const requireAdmin = requireRole('admin');

function requireAgentKey(req, res, next) {
  const expected = config.security.agentApiKey;
  if (!expected) {
    return res.status(503).json({ error: 'Agent API key is not configured on server' });
  }
  const provided = req.get('x-api-key') || '';
  if (!timingSafeMatch(provided, expected)) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  return next();
}

/**
 * Auth middleware for endpoints whose caller UI accepts only a URL (e.g. Voicebot post_call_webhook).
 * Accepts EITHER `x-api-key` header OR `?key=` query parameter using constant-time comparison.
 * Never logs the provided key or full URL.
 */
function requireAgentKeyOrQueryKey(req, res, next) {
  const expected = config.security.agentApiKey;
  if (!expected) {
    return res.status(503).json({ error: 'Agent API key is not configured on server' });
  }
  const headerKey = req.get('x-api-key') || '';
  const queryKey = typeof req.query?.key === 'string' ? req.query.key : '';
  const provided = headerKey || queryKey;
  if (!timingSafeMatch(provided, expected)) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  return next();
}

/**
 * Basic same-origin CSRF check for state-changing session routes.
 * (In addition to SameSite=Lax httpOnly cookies.)
 */
function checkSameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next(); // Non-browser clients (curl/tests)
  const host = req.get('host');
  try {
    const parsed = new URL(origin);
    if (host && parsed.host === host) return next();
    if (config.publicUrl) {
      const pub = new URL(config.publicUrl);
      if (parsed.host === pub.host) return next();
    }
  } catch {
    // Fall through to 403
  }
  return res.status(403).json({ error: 'Cross-origin request rejected' });
}

module.exports = {
  timingSafeMatch,
  requireAuth,
  requireRole,
  requireAdmin,
  requireAgentKey,
  requireAgentKeyOrQueryKey,
  checkSameOrigin,
};
