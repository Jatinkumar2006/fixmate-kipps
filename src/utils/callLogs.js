/**
 * Helpers for human-readable, audit-ready call logs, audit sentences,
 * phone masking (last 4 digits), and CSV formula-injection protection.
 * Zero external dependencies.
 */

const CALL_PURPOSES = Object.freeze([
  'technician_assignment',
  'technician_reminder',
  'technician_visit_check',
  'technician_reopen',
  'technician_voice_fallback',
  'chief_warden_escalation',
  'safety_alert',
  'resident_resolution_check',
  'resident_rating_request',
  'resident_schedule_notice',
  'repeat_fault_alert',
  'registration_confirmation',
  'other',
]);

const RECIPIENT_ROLES = Object.freeze(['technician', 'resident', 'admin', 'other']);
const CALL_TRIGGERS = Object.freeze(['scheduler', 'agent', 'admin', 'system']);

const PURPOSE_LABELS = Object.freeze({
  technician_assignment: 'Job assigned to technician',
  technician_reminder: 'Overdue reminder to technician',
  technician_visit_check: 'Visit check: did technician arrive?',
  technician_reopen: 'Reopened job sent back to technician',
  technician_voice_fallback: 'Voice follow-up (technician silent)',
  chief_warden_escalation: 'Escalated to Chief Warden',
  safety_alert: 'Emergency safety alert',
  resident_resolution_check: 'Check-in: was issue fixed?',
  resident_rating_request: 'Rating request (1–5)',
  resident_schedule_notice: 'Visit time shared with resident',
  repeat_fault_alert: 'Repeat fault alert',
  registration_confirmation: 'Registration approved call',
  other: 'Other call',
});

/**
 * Redact anything that looks like an API key, Bearer token, or secret before storing message_text.
 */
function redactSecrets(text, maxLen = 1000) {
  if (text === null || text === undefined) return null;
  const cleaned = String(text)
    .replace(/\b(Bearer|Api-Key|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]')
    .replace(/\b(x-api-key|api[_-]?key|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLen);
}

/**
 * Mask a phone number to show only the last 4 digits (e.g. "••••3210").
 */
function maskLast4(phone) {
  const s = String(phone || '').replace(/\D/g, '');
  if (s.length < 4) return '••••';
  return `••••${s.slice(-4)}`;
}

/**
 * Map raw outcome strings into human-readable labels and tone classes.
 */
function humanizeOutcome(outcome) {
  const raw = String(outcome || '').trim().toLowerCase();
  const isWa = raw.startsWith('wa:');
  const base = isWa ? raw.slice(3) : raw;
  const prefix = isWa ? 'WhatsApp — ' : '';

  if (base === 'mock_logged') {
    return { label: `${prefix}Simulated (demo mode)`, tone: 'info' };
  }
  if (base === 'requested') {
    return { label: `${prefix}Call requested`, tone: 'info' };
  }
  if (base === 'answered') {
    return { label: `${prefix}Answered`, tone: 'ok' };
  }
  if (base === 'no_answer' || base === 'no answer') {
    return { label: `${prefix}No answer`, tone: 'warn' };
  }
  if (base === 'triggered_via_campaign_webhook' || base === 'sent' || base === 'queued') {
    return { label: `${prefix}Sent`, tone: 'ok' };
  }
  if (base === 'received') {
    return { label: `${prefix}Inbound received`, tone: 'ok' };
  }
  if (base === 'outbound_disabled') {
    return { label: `${prefix}Paused (outbound calls off)`, tone: 'warn' };
  }
  if (base === 'deferred_outside_window') {
    return { label: `${prefix}Waiting for calling hours`, tone: 'warn' };
  }
  if (base === 'daily_cap_reached') {
    return { label: `${prefix}Paused (daily limit reached)`, tone: 'warn' };
  }
  if (base === 'max_attempts_reached') {
    return { label: `${prefix}Stopped (max 3 attempts)`, tone: 'warn' };
  }
  if (base === 'cooldown_active') {
    return { label: `${prefix}Waiting before retry`, tone: 'warn' };
  }
  if (base === 'busy_same_number') {
    return { label: `${prefix}Skipped (call already in progress)`, tone: 'warn' };
  }
  if (base === 'blocked_not_allowlisted') {
    return { label: `${prefix}Blocked (not on allowlist)`, tone: 'warn' };
  }
  if (base === 'skipped_no_key' || base === 'no_api_key' || base === 'missing_campaign_uuid' || base === 'skipped') {
    return { label: `${prefix}Skipped (not configured)`, tone: 'warn' };
  }
  if (base.includes('fail') || base.includes('error') || base === 'rejected') {
    return { label: `${prefix}Failed`, tone: 'bad' };
  }
  if (!base) {
    return { label: 'Unknown', tone: 'neutral' };
  }
  return { label: `${prefix}${base.replace(/_/g, ' ')}`, tone: 'neutral' };
}

function getPurposeLabel(purpose) {
  if (!purpose) return '';
  return PURPOSE_LABELS[purpose] || String(purpose).replace(/_/g, ' ');
}

function normalizePurpose(purpose) {
  if (!purpose) return null;
  const p = String(purpose).trim().toLowerCase();
  return CALL_PURPOSES.includes(p) ? p : 'other';
}

function normalizeRecipientRole(role) {
  if (!role) return null;
  const r = String(role).trim().toLowerCase();
  return RECIPIENT_ROLES.includes(r) ? r : 'other';
}

function normalizeTrigger(trigger) {
  if (!trigger) return null;
  const t = String(trigger).trim().toLowerCase();
  return CALL_TRIGGERS.includes(t) ? t : 'system';
}

function toPosIntOrNull(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Sanitize and bound all call_logs columns.
 */
function buildCallMeta(meta = {}) {
  return {
    ticket_id: toPosIntOrNull(meta.ticketId ?? meta.ticket_id),
    phone: String(meta.phone || '').trim().slice(0, 20),
    direction: meta.direction === 'inbound' ? 'inbound' : 'outbound',
    kipps_call_id: meta.callId || meta.kipps_call_id ? String(meta.callId || meta.kipps_call_id).trim().slice(0, 120) : null,
    outcome: meta.outcome ? String(meta.outcome).trim().slice(0, 80) : 'unknown',
    purpose: normalizePurpose(meta.purpose),
    recipient_role: normalizeRecipientRole(meta.recipientRole ?? meta.recipient_role),
    recipient_name: meta.recipientName ?? meta.recipient_name
      ? redactSecrets(meta.recipientName ?? meta.recipient_name, 120)
      : null,
    recipient_id: toPosIntOrNull(meta.recipientId ?? meta.recipient_id),
    resident_id: toPosIntOrNull(meta.residentId ?? meta.resident_id),
    message_text: redactSecrets(meta.messageText ?? meta.message_text ?? meta.message, 1000),
    category: meta.category ? String(meta.category).trim().toLowerCase().slice(0, 40) : null,
    location: meta.location ? redactSecrets(meta.location, 120) : null,
    complaint_snapshot: redactSecrets(meta.complaintSnapshot ?? meta.complaint_snapshot, 300),
    trigger: normalizeTrigger(meta.trigger),
    attempt_no: toPosIntOrNull(meta.attemptNo ?? meta.attempt_no),
    call_status: meta.callStatus ?? meta.call_status
      ? String(meta.callStatus ?? meta.call_status).trim().slice(0, 40)
      : null,
    deferred_until: meta.deferredUntil ?? meta.deferred_until ?? null,
  };
}

/**
 * Insert a structured call log entry. Never throws so ticket/scheduler flows stay resilient.
 */
async function insertCallLog(db, meta = {}) {
  if (!db || typeof db.query !== 'function') return;
  const row = buildCallMeta(meta);
  try {
    await db.query(
      `INSERT INTO call_logs
        (ticket_id, phone, direction, kipps_call_id, outcome,
         purpose, recipient_role, recipient_name, recipient_id, resident_id,
         message_text, category, location, complaint_snapshot, \`trigger\`,
         attempt_no, call_status, deferred_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.ticket_id,
        row.phone,
        row.direction,
        row.kipps_call_id,
        row.outcome,
        row.purpose,
        row.recipient_role,
        row.recipient_name,
        row.recipient_id,
        row.resident_id,
        row.message_text,
        row.category,
        row.location,
        row.complaint_snapshot,
        row.trigger,
        row.attempt_no,
        row.call_status || row.outcome,
        row.deferred_until,
      ]
    );
  } catch {
    try {
      await db.query(
        `INSERT INTO call_logs
          (ticket_id, phone, direction, kipps_call_id, outcome,
           purpose, recipient_role, recipient_name, recipient_id, resident_id,
           message_text, category, location, complaint_snapshot, \`trigger\`)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.ticket_id,
          row.phone,
          row.direction,
          row.kipps_call_id,
          row.outcome,
          row.purpose,
          row.recipient_role,
          row.recipient_name,
          row.recipient_id,
          row.resident_id,
          row.message_text,
          row.category,
          row.location,
          row.complaint_snapshot,
          row.trigger,
        ]
      );
    } catch {
      // Fallback for lightweight unit-test mocks or pre-migration tables
      try {
        await db.query(
          'INSERT INTO call_logs (ticket_id, phone, direction, kipps_call_id, outcome) VALUES (?, ?, ?, ?, ?)',
          [row.ticket_id, row.phone, row.direction, row.kipps_call_id, row.outcome]
        );
      } catch {
        // Never break ticket flow if call_logs insert fails
      }
    }
  }
}

/**
 * RFC-4180 CSV cell escaping with formula-injection protection.
 * Prefixes cells starting with =, +, -, @, \t, or \r with a single quote `'`.
 */
function csvEscape(val) {
  if (val === null || val === undefined) return '';
  let s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(','));
  }
  return lines.join('\r\n');
}

/**
 * Parse simple key:value tokens from audit_log.target strings.
 */
function parseAuditTarget(target) {
  const raw = String(target || '').trim();
  const out = {};
  const re = /(resident|staff|property|ticket|role|category|reason|inserted|updated|guardian_hashes|kipps|id|roster_match|tickets|events|calls|repeat_alerts|sync_queue|residents_queued):([^\s]+)/gi;
  let m;
  while ((m = re.exec(raw)) !== null) {
    out[m[1].toLowerCase()] = m[2];
  }
  // Capture multi-word reason if present
  const reasonMatch = /\breason:(.+)$/i.exec(raw);
  if (reasonMatch) out.reason = reasonMatch[1].trim();
  return out;
}

/**
 * Build a plain-English sentence and link metadata for an audit log row.
 * Deletion entries intentionally keep IDs only (never expose deleted PII).
 */
function formatAuditEntry(row, lookupMaps = {}) {
  const action = String(row.action || '');
  const roleRaw = String(row.actor_role || '').toLowerCase();
  const actorRole = roleRaw === 'admin'
    ? (row.actor_admin_label || 'Chief Warden')
    : (roleRaw || (row.actor_id ? 'user' : 'system'));
  const actorName = row.actor_name || (row.actor_id ? `User #${row.actor_id}` : 'System');
  const actorLabel = row.actor_id ? `${actorRole} (${actorName})` : 'System';

  const parsed = parseAuditTarget(row.target);
  const resId = toPosIntOrNull(parsed.resident);
  const staffId = toPosIntOrNull(parsed.staff);
  const propId = toPosIntOrNull(parsed.property);
  const ticketId = toPosIntOrNull(parsed.ticket);

  const isDelete = action.includes('delete') || action.includes('remove');
  const resName = !isDelete && resId && lookupMaps.residents ? lookupMaps.residents.get(resId) : null;
  const staffName = !isDelete && staffId && lookupMaps.staff ? lookupMaps.staff.get(staffId) : null;
  const propName = !isDelete && propId && lookupMaps.properties ? lookupMaps.properties.get(propId) : null;

  let sentence = `${actorLabel} performed ${action}`;
  let targetLink = null;

  if (action === 'resident.approve') {
    sentence = `${actorLabel} approved resident ${resName || `#${resId || '?'}`}`;
    if (parsed.kipps) sentence += ` (Kipps sync: ${parsed.kipps})`;
    if (resId) targetLink = { type: 'resident', id: resId, label: resName ? `${resName} (#${resId})` : `Resident #${resId}` };
  } else if (action === 'resident.reject') {
    sentence = `${actorLabel} rejected resident ${resName || `#${resId || '?'}`}`;
    if (parsed.reason) sentence += ` — reason: ${parsed.reason}`;
    if (resId) targetLink = { type: 'resident', id: resId, label: resName ? `${resName} (#${resId})` : `Resident #${resId}` };
  } else if (action === 'resident.block') {
    sentence = `${actorLabel} blocked resident ${resName || `#${resId || '?'}`}`;
    if (parsed.reason) sentence += ` — reason: ${parsed.reason}`;
    if (resId) targetLink = { type: 'resident', id: resId, label: resName ? `${resName} (#${resId})` : `Resident #${resId}` };
  } else if (action === 'resident.voice_self_register') {
    sentence = `Voice agent submitted registration request for ${resName || `resident #${resId || '?'}`}`;
    if (parsed.id) sentence += ` (ID ${parsed.id})`;
    if (resId) targetLink = { type: 'resident', id: resId, label: resName ? `${resName} (#${resId})` : `Resident #${resId}` };
  } else if (action === 'roster.import') {
    const ins = parsed.inserted || '0';
    const upd = parsed.updated || '0';
    const gh = parsed.guardian_hashes || '0';
    sentence = `${actorLabel} imported roster for ${propName || `property #${propId || '?'}`} (${ins} added, ${upd} updated, ${gh} guardian hashes saved)`;
    if (propId) targetLink = { type: 'property', id: propId, label: propName || `Property #${propId}` };
  } else if (action === 'staff.create') {
    sentence = `${actorLabel} added technician ${staffName || `#${staffId || '?'}`}`;
    if (parsed.category) sentence += ` (${parsed.category})`;
    if (staffId) targetLink = { type: 'staff', id: staffId, label: staffName ? `${staffName} (#${staffId})` : `Technician #${staffId}` };
  } else if (action === 'staff.update') {
    sentence = `${actorLabel} updated technician ${staffName || `#${staffId || '?'}`}`;
    if (staffId) targetLink = { type: 'staff', id: staffId, label: staffName ? `${staffName} (#${staffId})` : `Technician #${staffId}` };
  } else if (action === 'property.update_admin_phone') {
    sentence = `${actorLabel} updated escalation phone for ${propName || `property #${propId || '?'}`}`;
    if (propId) targetLink = { type: 'property', id: propId, label: propName || `Property #${propId}` };
  } else if (action === 'auth.login') {
    sentence = `${actorLabel} signed in to the portal`;
  } else if (action === 'demo.reset_tickets') {
    sentence = `${actorLabel} reset demo tickets (${parsed.tickets || '0'} tickets, ${parsed.events || '0'} events, ${parsed.calls || '0'} calls, ${parsed.repeat_alerts || '0'} repeat alerts cleared; ${parsed.residents_queued || '0'} approved residents queued to reset in Kipps)`;
  } else if (isDelete) {
    // Keep IDs only for deletion entries
    const idLabel = resId ? `resident #${resId}` : staffId ? `technician #${staffId}` : ticketId ? `ticket #${ticketId}` : propId ? `property #${propId}` : 'record';
    sentence = `${actorLabel} deleted ${idLabel}`;
  } else if (ticketId) {
    targetLink = { type: 'ticket', id: ticketId, label: `Ticket #${ticketId}` };
  }

  return {
    id: row.id,
    actor_id: row.actor_id,
    actor_name: actorName,
    actor_role: actorRole,
    actor_display: actorLabel,
    action,
    sentence,
    target: isDelete ? (resId ? `resident:${resId}` : staffId ? `staff:${staffId}` : ticketId ? `ticket:${ticketId}` : '') : (row.target || ''),
    target_link: targetLink,
    created_at: row.created_at,
  };
}

/**
 * Enrich a raw call_logs row for admin API display (masking phone unless showFullPhone is true).
 */
function formatCallLogRow(row, { showFullPhone = false } = {}) {
  const outcomeInfo = humanizeOutcome(row.outcome);
  const masked = maskLast4(row.phone);
  return {
    id: row.id,
    ticket_id: row.ticket_id || null,
    direction: row.direction || 'outbound',
    phone: showFullPhone ? (row.phone || '') : masked,
    phone_masked: masked,
    kipps_call_id: row.kipps_call_id || null,
    outcome: row.outcome || 'unknown',
    outcome_label: outcomeInfo.label,
    outcome_tone: outcomeInfo.tone,
    purpose: row.purpose || null,
    purpose_label: getPurposeLabel(row.purpose),
    recipient_role: row.recipient_role || null,
    recipient_name: row.recipient_name || null,
    recipient_id: row.recipient_id || null,
    resident_id: row.resident_id || null,
    resident_name: row.resident_name || null,
    message_text: row.message_text || null,
    category: row.category || null,
    location: row.location || null,
    complaint_snapshot: row.complaint_snapshot || null,
    trigger: row.trigger || null,
    attempt_no: row.attempt_no || null,
    call_status: row.call_status || row.outcome || null,
    deferred_until: row.deferred_until || null,
    created_at: row.created_at,
  };
}

module.exports = {
  CALL_PURPOSES,
  RECIPIENT_ROLES,
  CALL_TRIGGERS,
  PURPOSE_LABELS,
  redactSecrets,
  maskLast4,
  humanizeOutcome,
  getPurposeLabel,
  normalizePurpose,
  normalizeRecipientRole,
  normalizeTrigger,
  buildCallMeta,
  insertCallLog,
  csvEscape,
  toCsv,
  parseAuditTarget,
  formatAuditEntry,
  formatCallLogRow,
};
