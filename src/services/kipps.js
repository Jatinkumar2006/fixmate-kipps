/**
 * Kipps.AI API adapter — ALL Kipps calls live in this file only.
 *
 * Strictly derived from docs/kipps-openapi.yaml & docs/kipps-notes.md.
 * No invented endpoints. Never logs API keys or Authorization headers.
 *
 * Stage representation (since Kipps Contact has no native `stage` field):
 *   - custom_fields.stage  -> single_select custom field (`Registered`, `New complaint`, ...)
 *   - tags                 -> mirrored `stage:<slug>` tag (e.g. `stage:registered`),
 *                             replacing any previous `stage:*` tag on update.
 *
 * Outbound voice calls:
 *   - Controlled by MOCK_CALLS=true|false.
 *   - When MOCK_CALLS=true: logs call payload instead of dialing (never calls Kipps).
 *   - When MOCK_CALLS=false: POST /campaign/webhook/{campaign_uuid}/inbound/
 */

const axios = require('axios');
const { config, isKippsConfigured } = require('../config');
const { CONTACT_STAGES, ALL_STAGE_TAGS, stageToTag } = require('../utils/rules');
const { maskPhone, normalizePhone } = require('../utils/phone');

const CANONICAL_PREFIXES = Object.freeze({
  none: '',
  raw: '',
  '': '',
  bearer: 'Bearer',
  'api-key': 'Api-Key',
  token: 'Token',
});

function buildAuthHeaders(kippsCfg = config.kipps) {
  const rawPrefix = String(kippsCfg.authPrefix ?? kippsCfg.authScheme ?? 'none').trim();
  const lower = rawPrefix.toLowerCase();

  let authHeader;
  if (lower in CANONICAL_PREFIXES) {
    const canonical = CANONICAL_PREFIXES[lower];
    authHeader = canonical ? `${canonical} ${kippsCfg.apiKey}` : kippsCfg.apiKey;
  } else {
    // Allow explicit fallback (throws no secret)
    authHeader = `${rawPrefix} ${kippsCfg.apiKey}`;
  }

  const headers = {
    Authorization: authHeader,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (kippsCfg.orgId) {
    headers['X-Organization-ID'] = kippsCfg.orgId;
  }
  return headers;
}

function createKippsClient({ http = axios, cfg = config } = {}) {
  let stageFieldEnsured = false;

  const isReady = () => Boolean(
    cfg.kipps.apiKey &&
    !cfg.kipps.apiKey.includes('your_kipps_api_key') &&
    !cfg.kipps.apiKey.includes('replace_with')
  );

  function headers() {
    return buildAuthHeaders(cfg.kipps);
  }

  /**
   * Ensure the `stage` single_select custom field exists in Kipps Contacts.
   * POST /api/v1/contacts/custom-fields/
   */
  async function ensureStageCustomField() {
    if (stageFieldEnsured || !isReady()) return { ok: false, skipped: !isReady() };
    const base = cfg.kipps.baseUrl;
    const listRes = await http.get(`${base}/api/v1/contacts/custom-fields/`, {
      headers: headers(),
      timeout: 10000,
    });
    const fields = Array.isArray(listRes.data) ? listRes.data : [];
    const existing = fields.find((f) => String(f.name || '').toLowerCase() === 'stage');
    if (existing) {
      stageFieldEnsured = true;
      return { ok: true, id: existing.id, existed: true };
    }
    const createRes = await http.post(
      `${base}/api/v1/contacts/custom-fields/`,
      {
        name: 'stage',
        type: 'single_select',
        options: CONTACT_STAGES,
      },
      { headers: headers(), timeout: 10000 }
    );
    stageFieldEnsured = true;
    return { ok: true, id: createRes.data?.id || null, existed: false };
  }

  /**
   * Find an existing contact by exact phone number using GET /api/v1/contacts/contacts/?search=...
   */
  async function findContactByPhone(phone) {
    if (!isReady()) return null;
    const base = cfg.kipps.baseUrl;
    const res = await http.get(`${base}/api/v1/contacts/contacts/`, {
      params: { search: phone, page: 1, page_size: 10 },
      headers: headers(),
      timeout: 10000,
    });
    const results = res.data?.results || [];
    return results.find((c) => c.phone_number === phone) || null;
  }

  function splitName(fullName) {
    const clean = String(fullName || '').trim();
    if (!clean) return { first_name: null, last_name: null };
    const parts = clean.split(/\s+/);
    return {
      first_name: parts[0],
      last_name: parts.length > 1 ? parts.slice(1).join(' ') : null,
    };
  }

  function mergeTags(existingTags, { addTags = [], removeTags = [], stage = null }) {
    const existingNames = (existingTags || []).map((t) => (typeof t === 'string' ? t : t?.name)).filter(Boolean);
    const removeSet = new Set(removeTags.map((t) => String(t).toLowerCase()));
    if (stage) {
      for (const st of ALL_STAGE_TAGS) removeSet.add(st);
    }
    const keptExisting = existingNames.filter((name) => !removeSet.has(name.toLowerCase()));
    const out = [];
    const seen = new Set();
    for (const name of [...keptExisting, ...addTags, stage ? stageToTag(stage) : null]) {
      if (!name) continue;
      const lower = name.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        out.push(name);
      }
    }
    return out;
  }

  /**
   * Upsert a Kipps Contact.
   * Sets custom_fields.stage (single_select value) AND mirrored tag `stage:<slug>`.
   * Never throws away caller info or logs API keys.
   */
  async function upsertContact({
    phone,
    name,
    email = null,
    existingContactId = null,
    stage = null,
    addTags = [],
    removeTags = [],
    customFields = {},
    source = 'MANUAL',
  }) {
    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    const mergedFieldsPreview = { ...customFields };
    if (stage) mergedFieldsPreview.stage = stage;
    const mirroredTag = stage ? stageToTag(stage) : null;

    if (!isReady()) {
      console.log(
        `[KIPPS SKIP] Key not configured; would upsert ${maskPhone(phone)} stage=${stage || '-'} tag=${mirroredTag || '-'}`
      );
      return {
        ok: false,
        skipped: true,
        reason: 'kipps_not_configured',
        contactId: existingContactId || null,
        stage,
        stageTag: mirroredTag,
      };
    }

    try {
      await ensureStageCustomField();
    } catch (err) {
      // Non-fatal: continue upserting contact even if custom field creation isn't allowed
      console.warn(`[KIPPS WARN] ensureStageCustomField failed: ${err.response?.status || err.message}`);
    }

    const base = cfg.kipps.baseUrl;
    const { first_name, last_name } = splitName(name);

    try {
      let existing = null;
      if (existingContactId) {
        try {
          const getRes = await http.get(`${base}/api/v1/contacts/contacts/${existingContactId}/`, {
            headers: headers(),
            timeout: 10000,
          });
          existing = getRes.data || null;
        } catch (err) {
          if (err.response?.status !== 404) throw err;
        }
      }
      if (!existing) {
        existing = await findContactByPhone(phone);
      }

      if (existing && existing.id) {
        const nextTags = mergeTags(existing.tags, { addTags, removeTags, stage });
        const nextCustomFields = {
          ...(existing.custom_fields && typeof existing.custom_fields === 'object' ? existing.custom_fields : {}),
          ...mergedFieldsPreview,
        };
        const patchBody = {
          ...(first_name ? { first_name } : {}),
          ...(last_name !== null ? { last_name } : {}),
          ...(cleanEmail ? { email: cleanEmail } : {}),
          tags: nextTags,
          custom_fields: nextCustomFields,
        };
        await http.patch(`${base}/api/v1/contacts/contacts/${existing.id}/`, patchBody, {
          headers: headers(),
          timeout: 10000,
        });
        return {
          ok: true,
          action: 'updated',
          contactId: existing.id,
          stage,
          stageTag: mirroredTag,
          tags: nextTags,
        };
      }

      const nextTags = mergeTags([], { addTags, removeTags, stage });
      const createBody = {
        first_name,
        last_name,
        phone_number: phone,
        ...(cleanEmail ? { email: cleanEmail } : {}),
        tags: nextTags,
        custom_fields: mergedFieldsPreview,
        source,
      };
      const createRes = await http.post(`${base}/api/v1/contacts/contacts/`, createBody, {
        headers: headers(),
        timeout: 10000,
      });

      // OpenAPI ContactCreateUpdate omits `id` — fall back to search by phone if missing
      let createdId = createRes.data?.id || null;
      if (!createdId) {
        const found = await findContactByPhone(phone);
        createdId = found?.id || null;
      }

      return {
        ok: true,
        action: 'created',
        contactId: createdId,
        stage,
        stageTag: mirroredTag,
        tags: nextTags,
      };
    } catch (err) {
      const status = err.response?.status || null;
      console.error(`[KIPPS ERROR] upsertContact failed for ${maskPhone(phone)} (status=${status || err.code || 'err'})`);
      return {
        ok: false,
        skipped: false,
        error: status ? `kipps_http_${status}` : 'kipps_network_error',
        contactId: existingContactId || null,
      };
    }
  }

  /**
   * Poll lead workflow status using documented endpoint:
   * GET /campaign/leads/{uuid}/workflow-status/
   * Returns normalized status (`answered`, `no_answer`, `failed`, `requested`, etc.).
   */
  async function getLeadWorkflowStatus(leadUuid) {
    if (!leadUuid || !isReady()) return { ok: false, status: 'requested', raw: null };
    try {
      const res = await http.get(
        `${cfg.kipps.baseUrl}/campaign/leads/${encodeURIComponent(leadUuid)}/workflow-status/`,
        { headers: headers(), timeout: 10000 }
      );
      const rawStatus = String(res.data?.status || '').toLowerCase();
      let mapped = 'requested';
      if (rawStatus.includes('answer') && !rawStatus.includes('no')) mapped = 'answered';
      else if (rawStatus.includes('no_answer') || rawStatus.includes('no-answer') || rawStatus.includes('unanswered')) mapped = 'no_answer';
      else if (rawStatus.includes('fail') || rawStatus.includes('error')) mapped = 'failed';
      return { ok: true, status: mapped, raw: rawStatus || null };
    } catch {
      return { ok: false, status: 'requested', raw: null };
    }
  }

  /**
   * Outbound voice call via Kipps Campaign Workflow Webhook (ONLY documented endpoints):
   *   1. Upsert callee as Kipps Contact (POST/PATCH /api/v1/contacts/contacts/)
   *   2. Trigger workflow webhook:
   *      POST /campaign/webhook/{campaign_uuid}/inbound/
   *      (or POST /campaign/webhook/{campaign_uuid}/{node_id}/inbound/ if KIPPS_OUTBOUND_NODE_ID is set)
   *   3. If response returns a lead UUID, poll GET /campaign/leads/{uuid}/workflow-status/;
   *      otherwise honestly record outcome as "requested".
   *
   * When MOCK_CALLS=true (default for dev/demo safety), logs instead of calling Kipps.
   */
  async function triggerOutboundCall({
    phone,
    name,
    message,
    context = {},
    campaignUuid = null,
    nodeId = null,
    contactFields = {},
  }) {
    const targetCampaign = campaignUuid || cfg.kipps.outboundCampaignUuid;
    const targetNode = nodeId || cfg.kipps.outboundNodeId || '';

    if (cfg.mockCalls) {
      const mockId = `mock-call-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      console.log(`[MOCK_CALL] To ${maskPhone(phone)} | ${String(message || '').slice(0, 120)}`);
      return {
        ok: true,
        mocked: true,
        callId: mockId,
        outcome: 'mock_logged',
        callStatus: 'mock_logged',
      };
    }

    // Kill switch OUTBOUND_ENABLED (default false)
    if (cfg.outboundEnabled === false) {
      console.log(`[OUTBOUND DISABLED] Outbound call to ${maskPhone(phone)} blocked (OUTBOUND_ENABLED=false)`);
      return {
        ok: false,
        mocked: false,
        callId: null,
        outcome: 'outbound_disabled',
        callStatus: 'outbound_disabled',
      };
    }

    // Safety allowlist when MOCK_CALLS=false: only dial explicitly allowlisted E.164 numbers
    const allowlist = Array.isArray(cfg.outboundAllowlist) ? cfg.outboundAllowlist : [];
    const normalizedTarget = normalizePhone(phone) || phone;
    if (!allowlist.includes(normalizedTarget)) {
      const blockedId = `blocked-call-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      console.log(`[ALLOWLIST BLOCKED] Outbound call to ${maskPhone(phone)} mock-logged (not in OUTBOUND_ALLOWLIST)`);
      return {
        ok: true,
        mocked: true,
        callId: blockedId,
        outcome: 'blocked_not_allowlisted',
        callStatus: 'blocked_not_allowlisted',
      };
    }

    if (!isReady()) {
      return { ok: false, mocked: false, callId: null, outcome: 'kipps_not_configured', callStatus: 'failed' };
    }
    if (!targetCampaign) {
      return { ok: false, mocked: false, callId: null, outcome: 'missing_campaign_uuid', callStatus: 'failed' };
    }

    // Step 1: Upsert callee as Kipps Contact before triggering the call
    let contactId = null;
    try {
      const upsertRes = await upsertContact({
        phone: normalizedTarget,
        name: name || '',
        customFields: contactFields,
        source: 'VOICE_CALL',
      });
      contactId = upsertRes?.contactId || null;
    } catch {
      // Non-fatal: still proceed with webhook if contact upsert had a transient error
    }

    // Step 2: POST documented campaign webhook endpoint
    const url = targetNode
      ? `${cfg.kipps.baseUrl}/campaign/webhook/${encodeURIComponent(targetCampaign)}/${encodeURIComponent(targetNode)}/inbound/`
      : `${cfg.kipps.baseUrl}/campaign/webhook/${encodeURIComponent(targetCampaign)}/inbound/`;
    const payload = {
      phone_number: normalizedTarget,
      name: name || '',
      message: message || '',
      ...(contactId ? { kipps_contact_id: contactId } : {}),
      ...context,
    };

    try {
      const res = await http.post(url, payload, { headers: headers(), timeout: 10000 });
      const data = res.data || {};
      const leadUuid = data.lead_uuid || data.lead_id || null;
      const callId = leadUuid || data.workflow_id || data.execution_id || data.id || null;

      // Step 3: Poll workflow status ONLY if a lead UUID was actually returned
      let outcome = 'requested';
      let callStatus = 'requested';
      if (leadUuid && /^[0-9a-f-]{32,36}$/i.test(String(leadUuid))) {
        const polled = await getLeadWorkflowStatus(String(leadUuid));
        if (polled.ok && polled.status) {
          outcome = polled.status;
          callStatus = polled.status;
        }
      }

      return {
        ok: true,
        mocked: false,
        callId: callId ? String(callId) : `campaign-${Date.now()}`,
        outcome,
        callStatus,
        endpoint: targetNode
          ? '/campaign/webhook/{campaign_uuid}/{node_id}/inbound/'
          : '/campaign/webhook/{campaign_uuid}/inbound/',
      };
    } catch (err) {
      const status = err.response?.status || null;
      console.error(`[KIPPS ERROR] triggerOutboundCall failed for ${maskPhone(phone)} (status=${status || err.code || 'err'})`);
      return {
        ok: false,
        mocked: false,
        callId: null,
        outcome: status ? `api_error_${status}` : 'api_network_error',
        callStatus: 'failed',
      };
    }
  }

  /**
   * Send an approved WhatsApp template message via Kipps Integrations API.
   * POST /integrations/external/whatsapp/send-template/
   * (or /integrations/whatsapp-agent/send-template/ when whatsappNumber is configured)
   *
   * Note: Kipps OpenAPI only exposes template send endpoints (no free-form send).
   * When MOCK_CALLS=true, logs safely instead of sending.
   */
  async function sendWhatsAppTemplate({
    to,
    templateName,
    parameters = {},
    templateComponents = null,
    conversationId = null,
  }) {
    if (cfg.mockCalls) {
      const mockId = `mock-wa-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      console.log(`[MOCK_WA] To ${maskPhone(to)} | template=${templateName || 'fixmate_update'}`);
      return {
        ok: true,
        mocked: true,
        messageId: mockId,
        outcome: 'mock_logged',
      };
    }

    if (!isReady()) {
      return { ok: false, mocked: false, messageId: null, outcome: 'kipps_not_configured' };
    }
    if (!templateName) {
      return { ok: false, mocked: false, messageId: null, outcome: 'missing_whatsapp_template' };
    }

    const useAgentEndpoint = Boolean(cfg.kipps.whatsappNumber);
    const endpoint = useAgentEndpoint
      ? '/integrations/whatsapp-agent/send-template/'
      : '/integrations/external/whatsapp/send-template/';

    const payload = {
      agent_uuid: cfg.kipps.whatsappAgentUuid || null,
      to,
      template_name: templateName,
      parameters,
      conversation_id: conversationId,
      template_components: templateComponents,
      ...(useAgentEndpoint ? { whatsapp_number: cfg.kipps.whatsappNumber } : {}),
    };

    try {
      const res = await http.post(`${cfg.kipps.baseUrl}${endpoint}`, payload, {
        headers: headers(),
        timeout: 10000,
      });
      const messageId = res.data?.message_id || res.data?.id || `wa-${Date.now()}`;
      return {
        ok: true,
        mocked: false,
        messageId: String(messageId),
        outcome: 'whatsapp_template_sent',
      };
    } catch (err) {
      const status = err.response?.status || null;
      console.error(`[KIPPS ERROR] sendWhatsAppTemplate failed for ${maskPhone(to)} (status=${status || err.code || 'err'})`);
      return {
        ok: false,
        mocked: false,
        messageId: null,
        outcome: status ? `api_error_${status}` : 'api_network_error',
      };
    }
  }

  return {
    isReady,
    ensureStageCustomField,
    findContactByPhone,
    upsertContact,
    triggerOutboundCall,
    getLeadWorkflowStatus,
    sendWhatsAppTemplate,
  };
}

const kippsClient = createKippsClient();

module.exports = {
  createKippsClient,
  buildAuthHeaders,
  isKippsConfigured,
  ...kippsClient,
};
