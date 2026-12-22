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
    assert.match(regPage.body, /Register for FixMate/);

    const adminPage = await makeRequest(server, 'GET', '/admin');
    assert.equal(adminPage.status, 200);
    assert.match(adminPage.body, /Chief Warden Login/);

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
