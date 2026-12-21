#!/usr/bin/env node
/**
 * FixMate — Phase 0 Kipps.AI API Recon Script
 *
 * Zero external dependencies (uses Node 24 built-in fetch + fs).
 * NEVER prints or logs KIPPS_API_KEY or Authorization header values.
 *
 * What it does:
 *   1. Tests Authorization header formats on GET /api/v1/contacts/contacts/?page=1&page_size=1
 *   2. Prints ONLY which format succeeds (status codes only, never the key).
 *   3. Checks existing custom fields & tags, voicebots & campaigns (counts only).
 *   4. Creates ONE labelled test contact (FixMate RECON_TEST).
 *   5. Updates it via PATCH with a tag & custom field, then re-fetches to see
 *      whether PATCH merges or replaces tags/custom_fields.
 */

const fs = require('fs');
const path = require('path');

function loadEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnv(path.resolve(__dirname, '..', '.env'));

const BASE_URL = (process.env.KIPPS_BASE_URL || 'https://backend.kipps.ai').replace(/\/+$/, '');
const API_KEY = (process.env.KIPPS_API_KEY || '').trim();
const ORG_ID = (process.env.KIPPS_ORG_ID || '').trim();
const TEST_PHONE = (process.env.RECON_TEST_PHONE || '+919999900099').trim();

if (!API_KEY || API_KEY.includes('your_kipps_api_key')) {
  console.error('ERROR: KIPPS_API_KEY is missing or still a placeholder in .env');
  console.error('Steps:');
  console.error('  1. Copy .env.example to .env');
  console.error('  2. Put your real Kipps API key in KIPPS_API_KEY (never paste it in chat)');
  console.error('  3. Run: node scripts/recon.js');
  process.exit(1);
}

function buildHeaders(authHeaderBuilder, includeOrg) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...authHeaderBuilder(API_KEY),
  };
  if (includeOrg && ORG_ID) {
    headers['X-Organization-ID'] = ORG_ID;
  }
  return headers;
}

const AUTH_CANDIDATES = [
  { name: 'Authorization: Api-Key <key>', build: (k) => ({ Authorization: `Api-Key ${k}` }) },
  { name: 'Authorization: Bearer <key>', build: (k) => ({ Authorization: `Bearer ${k}` }) },
  { name: 'Authorization: Token <key>', build: (k) => ({ Authorization: `Token ${k}` }) },
  { name: 'Authorization: <key> (raw)', build: (k) => ({ Authorization: k }) },
  { name: 'X-API-Key: <key>', build: (k) => ({ 'X-API-Key': k }) },
];

async function safeJson(res) {
  const text = await res.text();
  try {
    return { json: JSON.parse(text), rawLen: text.length };
  } catch {
    return { json: null, rawLen: text.length, preview: text.slice(0, 120).replace(/\s+/g, ' ') };
  }
}

async function run() {
  console.log(`Target base URL: ${BASE_URL}`);
  console.log(`X-Organization-ID configured: ${ORG_ID ? 'yes' : 'no'}`);
  console.log('\n--- 1. Testing Auth Header Formats on GET /api/v1/contacts/contacts/ ---');

  let winner = null;
  for (const candidate of AUTH_CANDIDATES) {
    for (const includeOrg of ORG_ID ? [false, true] : [false]) {
      const label = includeOrg ? `${candidate.name} + X-Organization-ID` : candidate.name;
      try {
        const res = await fetch(`${BASE_URL}/api/v1/contacts/contacts/?page=1&page_size=1`, {
          method: 'GET',
          headers: buildHeaders(candidate.build, includeOrg),
        });
        console.log(`  [${res.status}] ${label}`);
        if (res.ok && !winner) {
          winner = { ...candidate, includeOrg, label };
        }
      } catch (err) {
        console.log(`  [ERR] ${label} -> ${err.message}`);
      }
    }
  }

  if (!winner) {
    console.error('\nNo auth format returned HTTP 2xx. Check KIPPS_API_KEY and KIPPS_BASE_URL (and KIPPS_ORG_ID if multi-org).');
    process.exit(2);
  }

  console.log(`\nWINNER: ${winner.label}`);
  const headers = buildHeaders(winner.build, winner.includeOrg);

  // 2. Inspect read-only metadata (counts & names only, no PII)
  console.log('\n--- 2. Metadata Discovery (counts & field/tag names only) ---');
  for (const ep of [
    { name: 'custom-fields', url: '/api/v1/contacts/custom-fields/' },
    { name: 'tags', url: '/api/v1/contacts/tags/' },
    { name: 'fields-names', url: '/api/v1/contacts/fields-names/' },
    { name: 'voicebots', url: '/speech/voicebot/' },
    { name: 'campaigns', url: '/campaign/campaigns/' },
    { name: 'whatsapp-agents', url: '/integrations/external/whatsapp/agents/' },
  ]) {
    try {
      const res = await fetch(`${BASE_URL}${ep.url}`, { method: 'GET', headers });
      const { json } = await safeJson(res);
      if (res.ok && Array.isArray(json)) {
        const names = ep.name === 'fields-names'
          ? json.slice(0, 15)
          : json.slice(0, 10).map((item) => item.name || item.id || '?');
        console.log(`  [${res.status}] ${ep.name}: count=${json.length}, sample=${JSON.stringify(names)}`);
      } else {
        console.log(`  [${res.status}] ${ep.name}: keys=${json && typeof json === 'object' ? Object.keys(json).join(',') : 'n/a'}`);
      }
    } catch (err) {
      console.log(`  [ERR] ${ep.name}: ${err.message}`);
    }
  }

  // 3. Create (or find) labelled test contact
  console.log(`\n--- 3. Creating labelled test contact (${TEST_PHONE}) ---`);
  const createBody = {
    first_name: 'FixMate',
    last_name: 'RECON_TEST',
    phone_number: TEST_PHONE,
    tags: ['fixmate-recon-initial'],
    custom_fields: { fixmate_recon_step: 'created' },
    source: 'MANUAL',
  };

  let contactId = null;
  const createRes = await fetch(`${BASE_URL}/api/v1/contacts/contacts/`, {
    method: 'POST',
    headers,
    body: JSON.stringify(createBody),
  });
  const createParsed = await safeJson(createRes);
  console.log(`  POST /api/v1/contacts/contacts/ -> HTTP ${createRes.status}`);
  if (createParsed.json && typeof createParsed.json === 'object') {
    console.log(`  Response keys: ${Object.keys(createParsed.json).join(', ')}`);
    if (createParsed.json.id) {
      contactId = createParsed.json.id;
      console.log(`  Returned id: ${contactId}`);
    } else if (!createRes.ok) {
      console.log(`  Error body (safe summary): ${JSON.stringify(createParsed.json).slice(0, 300)}`);
    }
  }

  // Fallback search by phone if POST didn't return id (e.g. schema omits id or contact already existed)
  if (!contactId) {
    const searchRes = await fetch(
      `${BASE_URL}/api/v1/contacts/contacts/?search=${encodeURIComponent(TEST_PHONE)}&page_size=5`,
      { method: 'GET', headers }
    );
    const searchParsed = await safeJson(searchRes);
    console.log(`  GET search fallback -> HTTP ${searchRes.status}`);
    const results = searchParsed.json?.results || [];
    const match = results.find((c) => c.phone_number === TEST_PHONE) || results[0];
    if (match?.id) {
      contactId = match.id;
      console.log(`  Found contact id via search: ${contactId}`);
    }
  }

  if (!contactId) {
    console.error('Could not create or locate test contact UUID. Stopping before PATCH test.');
    process.exit(3);
  }

  // 4. PATCH test contact to verify tag & custom_field merge vs replace behavior
  console.log(`\n--- 4. Updating test contact via PATCH /api/v1/contacts/contacts/${contactId}/ ---`);
  const patchBody = {
    tags: ['fixmate-recon-updated'],
    custom_fields: { fixmate_recon_stage: 'Assigned' },
  };
  const patchRes = await fetch(`${BASE_URL}/api/v1/contacts/contacts/${contactId}/`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(patchBody),
  });
  const patchParsed = await safeJson(patchRes);
  console.log(`  PATCH -> HTTP ${patchRes.status}`);
  if (!patchRes.ok && patchParsed.json) {
    console.log(`  PATCH error summary: ${JSON.stringify(patchParsed.json).slice(0, 300)}`);
  }

  // 5. Re-fetch to inspect final state
  const getRes = await fetch(`${BASE_URL}/api/v1/contacts/contacts/${contactId}/`, {
    method: 'GET',
    headers,
  });
  const getParsed = await safeJson(getRes);
  console.log(`  GET after PATCH -> HTTP ${getRes.status}`);
  if (getRes.ok && getParsed.json) {
    const c = getParsed.json;
    console.log('  Test contact final tags:', (c.tags || []).map((t) => (typeof t === 'string' ? t : t.name)));
    console.log('  Test contact final custom_fields:', c.custom_fields);
    console.log('  Test contact source:', c.source);
  }

  console.log('\nRecon complete. (No secrets were logged.)');
}

run().catch((err) => {
  console.error('Fatal recon error:', err.message);
  process.exit(99);
});
