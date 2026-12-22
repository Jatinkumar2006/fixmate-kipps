# FixMate — Security Notes (Phase 7)

Audit date: 21 Dec 2026

## Controls Verified

| Area | Control | Status |
|---|---|---|
| **SQL Injection** | Parameterized `?` placeholders used across all `db.query()` calls (`mysql2/promise` prepared statements). Dynamic `WHERE` clauses in `listResidents` append only hardcoded SQL snippets. | Verified |
| **Agent Webhook Auth** | Constant-time `crypto.timingSafeEqual` check (`x-api-key`) in `src/middleware/auth.js` prevents timing attacks. Fails closed (`503`) if `AGENT_API_KEY` is unset. `post_call_webhook` also accepts `?key=` (same constant-time compare, never logged) strictly because the Kipps webhook URL field does not accept custom headers; all 6 API Function tools still require the `x-api-key` header only. | Verified |
| **Portal Auth & Sessions** | `bcryptjs` password hashing (cost 10), `req.session.regenerate()` on login (prevents session fixation), `httpOnly`, `SameSite=Lax`, `Secure` cookie in production, plus `checkSameOrigin` CSRF guard on state-changing routes. | Verified |
| **Role & Ownership Checks** | `/api/admin/*` requires `role === 'admin'`. Agent endpoints call `getContext(phone)` first: residents see/confirm only their own tickets; technicians update/view only tickets where `assigned_to === technician.id`. Pending/rejected/blocked/unknown callers cannot create tickets. | Verified |
| **Rate Limiting** | `express-rate-limit`: 300 req/15m on `/api`, stricter 20 req/15m on `/api/register` & `/api/roster/lookup`, strictest 10 req/15m on `/api/auth/login`, and **5 req/hour per normalized phone** on `/api/agent/request_registration`. | Verified |
| **Voice Self-Registration Safety** | `POST /api/agent/request_registration` always inserts `status = 'pending'` (**never auto-approves**), enforces duplicate phone rejection, applies the salted-hash guardian phone check, logs `resident.voice_self_register` to `audit_log`, and rate-limits 5/phone/hour. | Verified |
| **Outbound Call Allowlist** | Even when `MOCK_CALLS=false`, `triggerOutboundCall()` checks `OUTBOUND_ALLOWLIST` (comma-separated E.164). Empty allowlist blocks all real dials; non-allowlisted numbers are mock-logged with `outcome: 'blocked_not_allowlisted'`. | Verified |
| **Input Validation** | Strict type, length, and enum checks on `/api/auth/*`, `/api/register`, `/api/roster/lookup`, `/api/admin/*`, and `/api/agent/*` (phone normalized to E.164, `description <= 1000`, `note <= 300`, `reason <= 250`, `confirmed` strictly boolean, `rating` integer 1–5, `category`/`priority` checked against allow-lists, JSON body object required). | Verified |
| **CSV Import Hardening** | 2 MB size cap, 5,000 row cap, header normalization. Guardian/parent phone columns are dropped before DB write and stored only as HMAC-SHA256 hashes in `guardian_phone_hashes`. | Verified |
| **Idempotency** | `post_call_webhook` deduplicates on `call_id` / `room_name`. `tickets` tracks `reminder_sent_at`, `voice_fallback_sent_at`, `escalated_at`, `rating_requested_at`. `repeat_alerts` enforces once-per-7-days per `(property_id, zone, category)`. | Verified |
| **Security Headers & XSS** | `helmet` with strict CSP (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`). Frontend JS renders all dynamic values exclusively via `textContent` / `createElement` (0 `innerHTML` / `outerHTML` / `eval` occurrences). | Verified |
| **Error & Log Hygiene** | Central error handler (`src/middleware/errors.js`) never exposes SQL queries, table names, or stack traces to clients. All phone numbers in Kipps logs are masked (`maskPhone`). Zero API keys, passwords, or `Authorization` headers are printed or logged. | Verified |
| **Secrets Management** | `.env` is in `.gitignore` before the first commit. Only placeholders appear in `.env.example`. | Verified |

## Known Limitations (Honest Disclosure)

1. **`ALLOW_IDENTIFIER_FALLBACK` (DEMO-ONLY fallback):** When Kipps web calls pass `{{phone_number}}` as `"Unknown"` or empty, `get_context` and `create_ticket` can fall back to looking up an **approved** resident by `identifier` (roll number / flat number / employee ID) and return their normalized phone for subsequent tool calls. This defaults to `true` when `DEMO_MODE=true` to support browser test calls, **but creates an identifier-guessing/impersonation risk in production**. Always set `ALLOW_IDENTIFIER_FALLBACK=false` in production deployments or gate with a PIN/OTP.
2. **Webhook query-string secret (`?key=`):** Accepted **only** on `POST /api/agent/post_call_webhook` because Kipps' `webhook_url` UI field accepts only a URL (no header config). Although FixMate never logs query strings (`errors.js` logs `req.path` only) and uses constant-time comparison, upstream proxies/load balancers may log URLs — rotate `AGENT_API_KEY` if exposed and prefer `x-api-key` headers wherever supported.
3. **In-memory Express session store:** Acceptable for a single-instance hackathon demo (Railway/Render single replica). For multi-replica production, swap to Redis or MySQL session store.
4. **Resident phone verification (v1):** Registration verifies against the official roster + blocks known guardian phone hashes, but does not yet run voice-call OTP proof-of-possession (listed as optional stretch in `AGENTS.md`).
5. **Caller ID spoofing:** Phone-based agent identity relies on Kipps/telephony carrier caller ID; high-security deployments should add a PIN or OTP challenge for sensitive actions.
6. **Kipps OpenAPI notes for `tech@kipps.ai`:** Reported in [kipps-notes.md](file:///d:/fixmate%20project/docs/kipps-notes.md) (undocumented `Authorization` header prefix, integer vs UUID contact ID mismatch, missing `id` on `POST /contacts/` response, deletion warning without `DELETE` endpoint, read-only voicebot functions endpoint). No unauthorized probing was performed.
7. **`trust proxy`:** Set to `1` for Railway/Render reverse proxies; verify exact hop count if placing behind an additional CDN.
