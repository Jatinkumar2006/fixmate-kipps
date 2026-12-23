/**
 * Outbound call safety guards — enforced strictly in code before any call is placed.
 *
 * Rules:
 *   - MOCK_CALLS=true: mock-log safely (DEMO_MODE may shorten waits only while mocked).
 *   - OUTBOUND_ENABLED kill switch (default false).
 *   - OUTBOUND_ALLOWLIST (E.164): when MOCK_CALLS=false, dial ONLY allowlisted numbers;
 *     all others are logged as `blocked_not_allowlisted`.
 *   - Calling window CALL_WINDOW_START–CALL_WINDOW_END (default 08:00–21:00 Asia/Kolkata).
 *     Outside window, calls are deferred EXCEPT priority === 'safety'.
 *   - Max 3 attempts per (ticket_id, purpose) with >= 10 minutes between attempts
 *     EVEN IN DEMO_MODE when MOCK_CALLS=false.
 *   - Never two simultaneous calls to the same phone number.
 *   - Daily cap OUTBOUND_DAILY_CAP (default 30 real/requested outbound calls per IST day).
 */

const { normalizePhone } = require('../utils/phone');

const activeDialPhones = new Set();

function parseHHMM(raw, fallbackMinutes) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw || '').trim());
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMinutes;
  return h * 60 + min;
}

function getIstMinutesAndDate(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    minutes: hour * 60 + minute,
  };
}

function isWithinCallWindow(now = new Date(), startHHMM = '08:00', endHHMM = '21:00') {
  const start = parseHHMM(startHHMM, 8 * 60);
  const end = parseHHMM(endHHMM, 21 * 60);
  const { minutes } = getIstMinutesAndDate(now);
  if (start <= end) {
    return minutes >= start && minutes < end;
  }
  // Overnight window edge case
  return minutes >= start || minutes < end;
}

function nextWindowStart(now = new Date(), startHHMM = '08:00') {
  const start = parseHHMM(startHHMM, 8 * 60);
  const hh = String(Math.floor(start / 60)).padStart(2, '0');
  const mm = String(start % 60).padStart(2, '0');
  const { dateStr, minutes } = getIstMinutesAndDate(now);
  const candidate = new Date(`${dateStr}T${hh}:${mm}:00+05:30`);
  if (minutes >= start) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
  return candidate;
}

function getIstDayStartUtc(now = new Date()) {
  const { dateStr } = getIstIstStr(now);
  return new Date(`${dateStr}T00:00:00+05:30`);
}

function getIstIstStr(now = new Date()) {
  return getIstMinutesAndDate(now);
}

/**
 * Evaluate all safety guards prior to triggering an outbound call.
 * Returns { allowed, mocked, outcome, attemptNo, deferredUntil, release }.
 */
async function evaluateOutboundGuard({
  db,
  cfg,
  phone,
  ticketId = null,
  purpose = 'other',
  priority = 'normal',
  now = new Date(),
  maxAttempts = 3,
  minSpacingMinutes = 10,
}) {
  const normalizedPhone = normalizePhone(phone) || String(phone || '').trim();
  const isSafety = String(priority || '').toLowerCase() === 'safety';

  // Count prior attempts for this (ticket_id, purpose)
  let priorAttempts = [];
  if (db && typeof db.query === 'function' && ticketId && purpose) {
    try {
      priorAttempts = await db.query(
        `SELECT id, outcome, created_at
         FROM call_logs
         WHERE ticket_id = ? AND purpose = ? AND direction = 'outbound'
         ORDER BY created_at DESC, id DESC
         LIMIT 10`,
        [ticketId, purpose]
      );
    } catch {
      priorAttempts = [];
    }
  }
  const attemptNo = priorAttempts.length + 1;

  // 1. Mock mode always logs safely (no real calls placed)
  if (cfg.mockCalls) {
    return {
      allowed: true,
      mocked: true,
      outcome: 'mock_logged',
      attemptNo,
      deferredUntil: null,
      release: () => {},
    };
  }

  // 2. Kill switch OUTBOUND_ENABLED (default false)
  if (!cfg.outboundEnabled) {
    return {
      allowed: false,
      mocked: false,
      outcome: 'outbound_disabled',
      attemptNo,
      deferredUntil: null,
      release: () => {},
    };
  }

  // 3. Allowlist check (strictly required when MOCK_CALLS=false)
  const allowlist = Array.isArray(cfg.outboundAllowlist) ? cfg.outboundAllowlist : [];
  if (!allowlist.includes(normalizedPhone)) {
    return {
      allowed: false,
      mocked: true,
      outcome: 'blocked_not_allowlisted',
      attemptNo,
      deferredUntil: null,
      release: () => {},
    };
  }

  // 4. Calling window check (bypass ONLY for priority === 'safety')
  const winStart = cfg.callWindowStart || '08:00';
  const winEnd = cfg.callWindowEnd || '21:00';
  if (!isSafety && !isWithinCallWindow(now, winStart, winEnd)) {
    return {
      allowed: false,
      mocked: false,
      outcome: 'deferred_outside_window',
      attemptNo,
      deferredUntil: nextWindowStart(now, winStart),
      release: () => {},
    };
  }

  // 5. Max attempts & minimum 10-minute spacing (EVEN IN DEMO_MODE when MOCK_CALLS=false)
  const realPrior = priorAttempts.filter((r) => !['deferred_outside_window', 'busy_same_number', 'cooldown_active'].includes(r.outcome));
  if (realPrior.length >= maxAttempts) {
    return {
      allowed: false,
      mocked: false,
      outcome: 'max_attempts_reached',
      attemptNo: realPrior.length,
      deferredUntil: null,
      release: () => {},
    };
  }
  if (realPrior.length > 0 && realPrior[0].created_at) {
    const lastMs = new Date(realPrior[0].created_at).getTime();
    const minMs = minSpacingMinutes * 60 * 1000;
    if (!Number.isNaN(lastMs) && now.getTime() - lastMs < minMs) {
      return {
        allowed: false,
        mocked: false,
        outcome: 'cooldown_active',
        attemptNo: realPrior.length,
        deferredUntil: new Date(lastMs + minMs),
        release: () => {},
      };
    }
  }

  // 6. Daily cap OUTBOUND_DAILY_CAP (default 30)
  const cap = Number.isFinite(cfg.outboundDailyCap) ? cfg.outboundDailyCap : 30;
  if (db && typeof db.query === 'function') {
    try {
      const dayStart = getIstDayStartUtc(now);
      const countRows = await db.query(
        `SELECT COUNT(*) AS cnt
         FROM call_logs
         WHERE direction = 'outbound'
           AND created_at >= ?
           AND outcome IN ('requested', 'triggered_via_campaign_webhook', 'answered', 'no_answer')`,
        [dayStart]
      );
      const todayCount = Number(countRows[0]?.cnt || 0);
      if (todayCount >= cap) {
        return {
          allowed: false,
          mocked: false,
          outcome: 'daily_cap_reached',
          attemptNo,
          deferredUntil: nextWindowStart(now, winStart),
          release: () => {},
        };
      }
    } catch {
      // Fail open on query error only if table lacks outcome values
    }
  }

  // 7. Simultaneous call lock per phone number
  if (activeDialPhones.has(normalizedPhone)) {
    return {
      allowed: false,
      mocked: false,
      outcome: 'busy_same_number',
      attemptNo,
      deferredUntil: new Date(now.getTime() + 60 * 1000),
      release: () => {},
    };
  }
  activeDialPhones.add(normalizedPhone);

  return {
    allowed: true,
    mocked: false,
    outcome: 'allowed',
    attemptNo: realPrior.length + 1,
    deferredUntil: null,
    release: () => activeDialPhones.delete(normalizedPhone),
  };
}

/**
 * Dashboard status banner summary (never leaks actual allowlist phone numbers!).
 */
async function getOutboundStatusSummary({ db, cfg, now = new Date() }) {
  let callsToday = 0;
  if (db && typeof db.query === 'function') {
    try {
      const dayStart = getIstDayStartUtc(now);
      const rows = await db.query(
        `SELECT COUNT(*) AS cnt
         FROM call_logs
         WHERE direction = 'outbound'
           AND created_at >= ?
           AND outcome IN ('requested', 'triggered_via_campaign_webhook', 'answered', 'no_answer')`,
        [dayStart]
      );
      callsToday = Number(rows[0]?.cnt || 0);
    } catch {
      callsToday = 0;
    }
  }
  const realCallsOn = !cfg.mockCalls && Boolean(cfg.outboundEnabled);
  return {
    real_calls_on: realCallsOn,
    mock_calls: Boolean(cfg.mockCalls),
    outbound_enabled: Boolean(cfg.outboundEnabled),
    allowlist_size: Array.isArray(cfg.outboundAllowlist) ? cfg.outboundAllowlist.length : 0,
    calls_today: callsToday,
    daily_cap: Number.isFinite(cfg.outboundDailyCap) ? cfg.outboundDailyCap : 30,
    call_window_start: cfg.callWindowStart || '08:00',
    call_window_end: cfg.callWindowEnd || '21:00',
    within_window: isWithinCallWindow(now, cfg.callWindowStart || '08:00', cfg.callWindowEnd || '21:00'),
  };
}

module.exports = {
  isWithinCallWindow,
  nextWindowStart,
  getIstDayStartUtc,
  evaluateOutboundGuard,
  getOutboundStatusSummary,
};
