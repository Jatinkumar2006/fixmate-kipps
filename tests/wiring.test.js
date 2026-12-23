const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

process.env.NODE_ENV = 'test';
process.env.AGENT_API_KEY = 'secret-test-agent-key';

const db = require('../src/db');
const { createApp } = require('../src/app');

function assertWiring(htmlFile, jsFiles) {
  const html = fs.readFileSync(path.join(__dirname, '..', htmlFile), 'utf8');
  const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]));
  const combinedJs = jsFiles.map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');

  // 1. No inline scripts, inline styles, or inline event handlers
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, `${htmlFile} must have no inline <script>`);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, `${htmlFile} must have no inline event handlers`);
  assert.equal(/\sstyle\s*=/i.test(html), false, `${htmlFile} must have no inline style=`);

  // 2. Zero native browser dialogs or innerHTML in JS
  assert.equal(/\bwindow\.(alert|confirm|prompt)\s*\(/.test(combinedJs), false, `${jsFiles.join(',')} must not use alert/confirm/prompt`);
  assert.equal(/\binnerHTML\b|\bouterHTML\b/.test(combinedJs), false, `${jsFiles.join(',')} must not use innerHTML`);

  // 3. Every getElementById referenced in JS exists in HTML
  for (const m of combinedJs.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    assert.ok(htmlIds.has(m[1]), `${htmlFile} missing id="${m[1]}" referenced by JS`);
  }

  // 4. Every non-submit <button id="..."> has an event listener wired in JS
  for (const m of html.matchAll(/<button\b([^>]*)>/gi)) {
    const attrs = m[1];
    if (/type=["']submit["']/i.test(attrs)) continue;
    const idMatch = /\bid=["']([^"']+)["']/.exec(attrs);
    if (!idMatch) continue;
    const id = idMatch[1];
    const hasDirectRef = combinedJs.includes(`'${id}'`) || combinedJs.includes(`"${id}"`);
    assert.ok(hasDirectRef, `${htmlFile} button id="${id}" has no JS binding`);
  }
}

test('static wiring: /admin HTML and JS IDs, buttons, and CSP hygiene', () => {
  assertWiring('public/admin.html', ['public/admin.js', 'public/theme.js']);
});

test('static wiring: /register HTML and JS IDs, buttons, and CSP hygiene', () => {
  assertWiring('public/register.html', ['public/register.js', 'public/theme.js']);
});

test('admin.js never displays raw JSON from scheduler run', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public/admin.js'), 'utf8');
  assert.equal(js.includes('JSON.stringify(res.stats'), false);
  assert.match(js, /Follow-up check finished\. Nothing needed action right now\./);
});

test('plain-English labels, Asia/Kolkata dates, and Technical details exist in /admin', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public/admin.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public/admin.html'), 'utf8');

  for (const label of [
    'Waiting for technician',
    'Visit scheduled',
    'Being fixed',
    'Fixed, waiting for resident to confirm',
    'Reopened by resident',
    'Passed to Chief Warden',
    'Safety risk',
    'Overdue by ',
    'Due in ',
    'Asia/Kolkata',
    'Technical details',
  ]) {
    assert.ok(js.includes(label), `public/admin.js must include plain-English text "${label}"`);
  }
  for (const help of ['Past its deadline', 'Passed to Chief Warden', 'Still being handled', 'Solved or closed', 'Technical details']) {
    assert.ok(html.includes(help), `public/admin.html must include "${help}"`);
  }
});

function makeReq(server, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port: addr.port,
        method,
        path: urlPath,
        headers: {
          ...headers,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let out = '';
        res.on('data', (c) => { out += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('GET /api/admin/tickets supports status, priority, category, tech-name search, and #id search', async () => {
  const bcrypt = require('bcryptjs');
  const hash = await bcrypt.hash('pass123', 4);
  const queries = [];
  const origQuery = db.query;

  db.query = async (sql, params = []) => {
    queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (sql.includes('FROM users u')) {
      return [{ id: 1, property_id: 1, role: 'admin', name: 'Warden', phone: '+919829000001', email: 'w@example.com', password_hash: hash, status: 'active', property_name: 'Hostel', property_type: 'hostel', admin_label: 'Chief Warden' }];
    }
    if (sql.includes('INSERT INTO audit_log')) return { insertId: 1 };
    if (sql.includes('FROM tickets t')) {
      return [{ id: 42, status: 'scheduled', priority: 'urgent', category: 'electrical', location: 'Block A, Room 102', technician_name: 'Ramesh', resident_name: 'Student A', description: 'Fan broken' }];
    }
    return [];
  };

  const app = createApp();
  const server = app.listen(0);
  try {
    const login = await makeReq(server, 'POST', '/api/auth/login', {}, { identifier: 'w@example.com', password: 'pass123' });
    assert.equal(login.status, 200);
    const cookie = (Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']).split(';')[0];

    const r1 = await makeReq(server, 'GET', '/api/admin/tickets?status=scheduled&priority=urgent&category=electrical&search=Ramesh', { Cookie: cookie });
    assert.equal(r1.status, 200);
    const lastSql = queries.filter((q) => q.sql.includes('FROM tickets t')).pop();
    assert.ok(lastSql.sql.includes('t.status = ?'));
    assert.ok(lastSql.sql.includes('t.priority = ?'));
    assert.ok(lastSql.sql.includes('t.category = ?'));
    assert.ok(lastSql.sql.includes('s.name LIKE ?'), 'ticket search must match technician name');
    assert.ok(lastSql.sql.includes("'scheduled'"), 'ORDER BY FIELD must include scheduled status');
    assert.deepEqual(lastSql.params.slice(0, 3), ['scheduled', 'urgent', 'electrical']);

    const r2 = await makeReq(server, 'GET', '/api/admin/tickets?search=%2342', { Cookie: cookie });
    assert.equal(r2.status, 200);
    const idSql = queries.filter((q) => q.sql.includes('FROM tickets t')).pop();
    assert.ok(idSql.sql.includes('t.id = ?'), 'numeric #id search must match t.id');
    assert.equal(idSql.params[0], 42);

    const dash = await makeReq(server, 'GET', '/api/admin/dashboard', { Cookie: cookie });
    assert.equal(dash.status, 200);
  } finally {
    db.query = origQuery;
    server.close();
  }
});
