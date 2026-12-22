const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'test';
process.env.AGENT_API_KEY = 'secret-test-agent-key';

const { timingSafeMatch } = require('../src/middleware/auth');
const { AppError, errorHandler } = require('../src/middleware/errors');
const { createApp } = require('../src/app');

function makeRequest(server, method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const reqHeaders = {
      ...headers,
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
    };
    const req = http.request(
      { host: '127.0.0.1', port: addr.port, method, path, headers: reqHeaders },
      (res) => {
        let out = '';
        res.on('data', (chunk) => { out += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('timingSafeMatch validates API keys safely', () => {
  assert.equal(timingSafeMatch('abc123', 'abc123'), true);
  assert.equal(timingSafeMatch('abc124', 'abc123'), false);
  assert.equal(timingSafeMatch('short', 'muchlongerkey'), false);
  assert.equal(timingSafeMatch('', 'abc'), false);
  assert.equal(timingSafeMatch(null, 'abc'), false);
});

test('errorHandler never leaks SQL or stack traces on 500 errors', () => {
  let statusCode = null;
  let jsonBody = null;
  const res = {
    status(code) { statusCode = code; return this; },
    json(body) { jsonBody = body; return this; },
  };
  const fakeErr = new Error('SELECT password_hash FROM users WHERE id = 1 -- secret leak');
  fakeErr.stack = 'Error: secret stack';
  const origConsoleError = console.error;
  console.error = () => {};
  try {
    errorHandler(fakeErr, { method: 'GET', path: '/api/test' }, res, () => {});
  } finally {
    console.error = origConsoleError;
  }
  assert.equal(statusCode, 500);
  assert.deepEqual(jsonBody, { error: 'Internal server error' });

  // AppError preserves safe user-facing message
  errorHandler(new AppError(400, 'Bad phone', 'INVALID_PHONE'), { method: 'POST', path: '/api/register' }, res, () => {});
  assert.equal(statusCode, 400);
  assert.deepEqual(jsonBody, { error: 'Bad phone', code: 'INVALID_PHONE' });
});

test('app protects /api/admin/* and serves /register & /admin with helmet headers', async () => {
  const app = createApp();
  const server = app.listen(0);
  try {
    const adminRes = await makeRequest(server, 'GET', '/api/admin/residents');
    assert.equal(adminRes.status, 401);

    const agentNoKey = await makeRequest(server, 'POST', '/api/agent/get_context');
    assert.equal(agentNoKey.status, 401);

    const agentBadKey = await makeRequest(server, 'POST', '/api/agent/get_context', { 'x-api-key': 'wrong-key' });
    assert.equal(agentBadKey.status, 401);

    const regPage = await makeRequest(server, 'GET', '/register');
    assert.equal(regPage.status, 200);
    assert.ok(regPage.headers['content-security-policy']);
    assert.ok(regPage.headers['x-content-type-options'] === 'nosniff');
    assert.match(regPage.body, /Register your number/);
    assert.match(regPage.body, /\/assets\/fixmate-logo-light\.png/);
    assert.match(regPage.body, /\/assets\/fixmate-logo-dark\.png/);
    assert.match(regPage.body, /\/assets\/favicon\.svg/);
    assert.match(regPage.body, /<head>[\s\S]*\/public\/theme\.js[\s\S]*<\/head>/);
    assert.doesNotMatch(regPage.body, /fonts\.googleapis|fonts\.gstatic|https?:\/\//i);

    const adminPage = await makeRequest(server, 'GET', '/admin');
    assert.equal(adminPage.status, 200);
    assert.match(adminPage.body, /Chief Warden login/);
    assert.match(adminPage.body, /\/assets\/fixmate-logo-light\.png/);
    assert.match(adminPage.body, /\/assets\/fixmate-logo-dark\.png/);
    assert.match(adminPage.body, /\/assets\/favicon\.svg/);
    assert.match(adminPage.body, /<head>[\s\S]*\/public\/theme\.js[\s\S]*<\/head>/);
    assert.doesNotMatch(adminPage.body, /fonts\.googleapis|fonts\.gstatic|https?:\/\//i);

    const darkLogo = await makeRequest(server, 'GET', '/assets/fixmate-logo-dark.png');
    assert.equal(darkLogo.status, 200);
    assert.match(darkLogo.headers['content-type'] || '', /image\/png/);
    assert.match(darkLogo.headers['cache-control'] || '', /max-age=/);

    const lightLogo = await makeRequest(server, 'GET', '/assets/fixmate-logo-light.png');
    assert.equal(lightLogo.status, 200);
    assert.match(lightLogo.headers['content-type'] || '', /image\/png/);
    assert.match(lightLogo.headers['cache-control'] || '', /max-age=/);

    const favicon = await makeRequest(server, 'GET', '/assets/favicon.svg');
    assert.equal(favicon.status, 200);
    assert.match(favicon.headers['content-type'] || '', /image\/svg\+xml/);

    // Input validation sweep on agent routes
    const authHeaders = { 'x-api-key': 'secret-test-agent-key' };
    const badCat = await makeRequest(server, 'POST', '/api/agent/create_ticket', authHeaders, {
      phone: '+919829200001', description: 'fan broken', category: 'invalid_cat',
    });
    assert.equal(badCat.status, 400);

    const longDesc = await makeRequest(server, 'POST', '/api/agent/create_ticket', authHeaders, {
      phone: '+919829200001', description: 'x'.repeat(1005),
    });
    assert.equal(longDesc.status, 400);

    const badConfirmed = await makeRequest(server, 'POST', '/api/agent/confirm_ticket', authHeaders, {
      phone: '+919829200001', ticket_id: 1, confirmed: 'yes',
    });
    assert.equal(badConfirmed.status, 400);

    // post_call_webhook accepts ?key= query param (constant-time compare) AND x-api-key header
    const whBad = await makeRequest(server, 'POST', '/api/agent/post_call_webhook?key=wrong-key', {}, {
      phone: '+919829200001', transcript_summary: 'fan broken',
    });
    assert.equal(whBad.status, 401);

    // Non-object body fails validation (400) -> proves auth passed via ?key=
    const whValidQueryAuth = await makeRequest(server, 'POST', '/api/agent/post_call_webhook?key=secret-test-agent-key', {}, []);
    assert.equal(whValidQueryAuth.status, 400);

    // Non-webhook agent tools MUST still reject ?key= without x-api-key header
    const ctxQueryOnly = await makeRequest(server, 'POST', '/api/agent/get_context?key=secret-test-agent-key', {}, {
      phone: '+919829200001',
    });
    assert.equal(ctxQueryOnly.status, 401);

    // request_registration requires x-api-key
    const regNoKey = await makeRequest(server, 'POST', '/api/agent/request_registration', {}, {
      phone: '+919829300099', identifier: 'MBM2024CS099', name: 'Test',
    });
    assert.equal(regNoKey.status, 401);
  } finally {
    server.close();
  }
});

test('selfRegisterLimiter caps requests at 5 per phone per hour', async () => {
  const express = require('express');
  const { createSelfRegisterLimiter } = require('../src/middleware/rateLimit');
  const app = express();
  app.use(express.json());
  app.post('/test-reg', createSelfRegisterLimiter({ max: 5, windowMs: 60 * 60 * 1000 }), (req, res) => {
    res.json({ ok: true });
  });
  const server = app.listen(0);
  try {
    for (let i = 0; i < 5; i++) {
      const r = await makeRequest(server, 'POST', '/test-reg', {}, { phone: '9829400001' });
      assert.equal(r.status, 200);
    }
    // 6th call with normalized equivalent phone -> 429
    const blocked = await makeRequest(server, 'POST', '/test-reg', {}, { phone: '+91 98294-00001' });
    assert.equal(blocked.status, 429);

    // Different phone still allowed
    const other = await makeRequest(server, 'POST', '/test-reg', {}, { phone: '+919829400002' });
    assert.equal(other.status, 200);
  } finally {
    server.close();
  }
});

test('maskDisplayName hides full surname for unauthenticated lookup', () => {
  const { maskDisplayName } = require('../src/routes/register');
  assert.equal(maskDisplayName('Aarav Sharma'), 'Aarav S.');
  assert.equal(maskDisplayName('Mohit Kumar Gaur'), 'Mohit G.');
  assert.equal(maskDisplayName('Harshvardhan'), 'Harshvardhan');
  assert.equal(maskDisplayName('  '), '');
});

test('GET /api/config/public exposes only optional PUBLIC_VOICE_NUMBER', async () => {
  const { config } = require('../src/config');
  const prev = config.publicVoiceNumber;
  const app = createApp();
  const server = app.listen(0);
  try {
    config.publicVoiceNumber = '';
    const rUnset = await makeRequest(server, 'GET', '/api/config/public');
    assert.equal(rUnset.status, 200);
    assert.deepEqual(JSON.parse(rUnset.body), { public_voice_number: null });

    config.publicVoiceNumber = '+910000000000';
    const rSet = await makeRequest(server, 'GET', '/api/config/public');
    assert.equal(rSet.status, 200);
    assert.deepEqual(JSON.parse(rSet.body), { public_voice_number: '+910000000000' });
  } finally {
    config.publicVoiceNumber = prev;
    server.close();
  }
});

test('POST /api/roster/lookup returns masked name only with no email, phone, or room details', async () => {
  const regService = require('../src/services/registration');
  const origLookup = regService.lookupRoster;
  regService.lookupRoster = async (propertyId, identifier) => {
    if (identifier.trim().toUpperCase() === 'MBM2024CS001') {
      return {
        id: 1,
        property_id: propertyId,
        identifier: 'MBM2024CS001',
        name: 'Aarav Sharma',
        email: 'aarav.secret@example.com',
        phone: '+919829099999',
        block_or_building: 'Block A',
        room_or_flat: '214',
        zone: 'Block A - Floor 2',
        department_or_year: 'CSE - 2nd Year',
      };
    }
    return null;
  };

  const app = createApp();
  const server = app.listen(0);
  try {
    const matched = await makeRequest(server, 'POST', '/api/roster/lookup', {}, {
      property_id: 1,
      identifier: 'mbm2024cs001',
    });
    assert.equal(matched.status, 200);
    const parsed = JSON.parse(matched.body);
    assert.deepEqual(Object.keys(parsed).sort(), ['identifier', 'masked_name', 'match']);
    assert.deepEqual(parsed, {
      match: true,
      identifier: 'MBM2024CS001',
      masked_name: 'Aarav S.',
    });
    // Ensure zero leakage of sensitive/full fields
    assert.equal(matched.body.includes('aarav.secret@example.com'), false);
    assert.equal(matched.body.includes('9829099999'), false);
    assert.equal(matched.body.includes('Sharma'), false);
    assert.equal(matched.body.includes('214'), false);
    assert.equal(matched.body.includes('Block A'), false);
    assert.equal(matched.body.includes('email'), false);
    assert.equal(matched.body.includes('phone'), false);

    const unmatched = await makeRequest(server, 'POST', '/api/roster/lookup', {}, {
      property_id: 1,
      identifier: 'NOPE999',
    });
    assert.equal(unmatched.status, 200);
    assert.deepEqual(JSON.parse(unmatched.body), {
      match: false,
      identifier: 'NOPE999',
      masked_name: null,
    });

    const badReq = await makeRequest(server, 'POST', '/api/roster/lookup', {}, {
      property_id: 'abc',
      identifier: '',
    });
    assert.equal(badReq.status, 400);
  } finally {
    regService.lookupRoster = origLookup;
    server.close();
  }
});

test('rosterLookupLimiter caps unauthenticated ID checks per IP', async () => {
  const express = require('express');
  const { createRosterLookupLimiter } = require('../src/middleware/rateLimit');
  const app = express();
  app.use(express.json());
  app.post('/test-lookup', createRosterLookupLimiter({ max: 3, windowMs: 60 * 1000 }), (req, res) => {
    res.json({ ok: true });
  });
  const server = app.listen(0);
  try {
    for (let i = 0; i < 3; i++) {
      const r = await makeRequest(server, 'POST', '/test-lookup', {}, { property_id: 1, identifier: 'ID' + i });
      assert.equal(r.status, 200);
    }
    const blocked = await makeRequest(server, 'POST', '/test-lookup', {}, { property_id: 1, identifier: 'ID3' });
    assert.equal(blocked.status, 429);
  } finally {
    server.close();
  }
});
