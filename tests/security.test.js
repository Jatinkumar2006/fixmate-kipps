const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'test';
process.env.AGENT_API_KEY = 'secret-test-agent-key';

const { timingSafeMatch } = require('../src/middleware/auth');
const { AppError, errorHandler } = require('../src/middleware/errors');
const { createApp } = require('../src/app');

function makeRequest(server, method, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const req = http.request(
      { host: '127.0.0.1', port: addr.port, method, path, headers },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }
    );
    req.on('error', reject);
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
    assert.match(adminPage.body, /Administrator Login/);
  } finally {
    server.close();
  }
});
