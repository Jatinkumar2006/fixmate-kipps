# FixMate

**AI-powered maintenance-complaint workflow for Indian hostels, housing societies, and offices — built for Kipps.AI Agentic AI Hackathon Season 2 (Customer Support Track).**

Demo project: **MBM Boys Hostel, Jodhpur** (`Chief Warden` admin role, configurable per property as `Society Manager` / `Facility Manager`).

- **Live Demo (Resident Registration):** https://fixmate-kipps-production.up.railway.app/register
- **Live Demo (Chief Warden Desk):** https://fixmate-kipps-production.up.railway.app/admin
- **GitHub Repo:** https://github.com/Jatinkumar2006/fixmate-kipps

---

## Problem

A hostel student wakes up to a broken ceiling fan in Room 214. Today, they tell the guard or warden by word of mouth, who maybe tells an electrician, who shows up whenever. There is **no ticket number, no deadline, no visibility, no escalation**, and when the same floor keeps losing power or leaking pipes three times a month, **nobody notices the pattern**.

## Solution

FixMate turns word-of-mouth maintenance into an accountable, automated workflow powered by **Kipps Contacts (CMS)** and the **Kipps Voicebot**:

1. **Resident Registration & Approval (`/register`, `/admin`):** Residents submit their details with their **own mobile number** (verified against an official college/society roster; guardian/parent phone numbers are blocked using salted SHA-256 hashes only). The Chief Warden approves them — triggering the **SAVE** automation to upsert their Kipps Contact.
2. **Hinglish / Hindi / English Voice Intake:** Approved residents call the Kipps Voicebot. Unregistered, pending, rejected, or blocked callers are refused politely.
3. **AI Action (`create_ticket`):** Classifies category & priority via deterministic rules (`src/utils/rules.js`), prevents duplicate open same-category tickets, assigns the least-loaded technician, stores optional resident `availability`, syncs Kipps Contact stage/tags, and contacts the technician asking when he can visit (no invented ETA).
4. **Scheduling & Callback Loop (`update_ticket` + `node-cron`, idempotent):**
   - Technician commits to a visit slot (`status: "scheduled"`, `scheduled_for` ISO 8601 `Asia/Kolkata`, future & within 7 days) → Contact moves to **`Scheduled`** (`stage:scheduled`, `custom_fields.scheduled_for`) and resident is notified with the exact day & time.
   - **Pre-slot** (`assigned` / `reopened`): overdue reminder + escalation if no slot is committed by `due_at`.
   - **Post-slot** (`scheduled`): reminder **30 min before `scheduled_for`** (1 min in `DEMO_MODE`), escalating to the Chief Warden with full `ticket_events` history if `scheduled_for + grace` passes with no resolve.
   - **Safety outbound guard:** when `MOCK_CALLS=false`, only E.164 numbers in `OUTBOUND_ALLOWLIST` are dialed; everything else is mock-logged (`blocked_not_allowlisted`).
   - **Resolution confirmation loop** ("haan" closes + rating check-in; "nahi" clears slot, reopens, asks technician for a new slot, informs Chief Warden; 2nd reopen auto-escalates).
   - **Repeat-fault detection** (3+ tickets in same property + zone + category within 30 days → `repeat-zone` tag + Chief Warden alert once per 7 days).
5. **Admin Dashboard (`/admin`):** Live counts (open, late, escalated, fixed, pending approvals), unified chronological ticket **Activity** view (ticket events + calls in one story), escalated list, repeat-fault zones, residents with Kipps stage/tags, CSV roster import, technician management, human-readable **Audit log**, and **audit-ready Call logs** (purpose, role/name, ticket context, complaint snapshot, expandable spoken text, plain-English result labels such as `Simulated (demo mode)`, last-4 phone masking with admin-only `"Show full numbers"` toggle, filters, and formula-safe CSV export).

> **Source of truth:** Full tickets and `ticket_events` history live in **MySQL**. Each **Kipps Contact** holds the person's **current stage, tags, and custom fields** — always computed from their latest **ACTIVE** ticket (or `Closed` / `Registered` when none are active).

---

## Architecture

```mermaid
flowchart TD
    R["Resident / Student"] -->|1. Register| WEB["FixMate Portal (/register)"]
    W["Chief Warden"] -->|2. Approve / Manage| ADM["FixMate Dashboard (/admin)"]
    WEB --> API["Node.js + Express API"]
    ADM --> API

    R -->|3. Hinglish Voice Call| KVB["Kipps Voicebot (Inbound)"]
    KVB -->|Tools (x-api-key) OR post_call_webhook| API

    API --> DB[("MySQL 8+ (Tickets, Roster, Events, Retry Queue)")]
    API --> KAPI["src/services/kipps.js"]
    KAPI -->|Upsert Contact, stage, tags, fields| KCMS["Kipps Contacts (CMS)"]
    KAPI -->|Campaign Webhook (MOCK_CALLS=false)| KOUT["Kipps Outbound Voice Call"]
    KOUT --> TECH["Technician"]
    KOUT --> W

    CRON["node-cron Scheduler (Every 1 min)"] --> API
    CRON -->|Reminder / Escalation / Voice Fallback / Rating / Repeat Fault / Sync Retry| KAPI
```

---

## How Kipps.AI Is Used

### 1. Kipps Contacts (CMS) Mapping Table

Because Kipps OpenAPI has no native `stage` field on Contacts (`docs/kipps-notes.md`), FixMate models pipeline stages cleanly using a **`single_select` custom field named `stage`** plus a **mirrored `stage:<slug>` tag** (replacing any prior `stage:*` tag on update):

| FixMate Concept | Kipps Contact Field / Tag | Type / Example |
|---|---|---|
| Role | `custom_fields.role` | `text` (`resident`) |
| Property | `custom_fields.property` | `text` (`MBM Boys Hostel, Jodhpur`) |
| Block / Building | `custom_fields.block` | `text` (`Block A`) |
| Room / Flat | `custom_fields.room` | `text` (`214`) |
| Zone | `custom_fields.zone` | `text` (`Block A - Floor 2`) |
| Official ID | `custom_fields.identifier` | `text` (`MBM2024CS001`) |
| Latest Active Ticket ID | `custom_fields.last_ticket_id` | `text` (`42`) |
| Category | `custom_fields.category` + tag | `electrical`, `plumbing`, `wifi`, `carpentry`, `cleaning`, `other` |
| Priority | `custom_fields.priority` + tag | `normal`, `urgent`, `safety` |
| Last Rating | `custom_fields.last_rating` | `text` (`1`–`5`) |
| **Pipeline Stage** | `custom_fields.stage` (`single_select`) | `Registered`, `New complaint`, `Assigned`, `Scheduled`, `In progress`, `Resolved`, `Closed`, `Reopened`, `Escalated` |
| **Mirrored Stage Tag** | `tags[]` | `stage:registered`, `stage:new-complaint`, `stage:assigned`, `stage:scheduled`, `stage:in-progress`, `stage:resolved`, `stage:closed`, `stage:reopened`, `stage:escalated` |
| Scheduled Slot | `custom_fields.scheduled_for` | ISO 8601 datetime |
| Access / Status Tags | `tags[]` | `approved-resident`, `rejected`, `blocked` |
| Alert Tags | `tags[]` | `escalated`, `repeat-zone` |

### 2. Kipps API Behavior (Verified Live via `scripts/recon.js`)
- **Auth header:** `Authorization: Api-Key <key>` (set `KIPPS_AUTH_PREFIX=Api-Key`; `Bearer`, `Token`, raw, and `X-API-Key` return `401`).
- **Create Contact (`POST /api/v1/contacts/contacts/`):** returns `HTTP 201` **with `id` (UUID)** on the live API (even though the OpenAPI schema omits `id`).
- **Update Contact (`PATCH /api/v1/contacts/contacts/{id}/`):** **replaces `tags`** (so `src/services/kipps.js` reads and merges existing tags before patching) and **merges `custom_fields`** using field **names**.

### 3. Kipps Voicebot Usage
- **Inbound complaint calls:** Voicebot follows the prompt in [docs/agent-setup.md](docs/agent-setup.md) and calls `get_context`, `request_registration` (voice self-registration for unknown callers — creates a **pending** record only, never auto-approves, rate-limited 5/phone/hour), `create_ticket`, `get_ticket_status`, `update_ticket`, `set_availability`, `confirm_ticket`, and `escalate_ticket` (all secured with constant-time `x-api-key`).
- **Outbound technician & Chief Warden calls:** Routed through `src/services/channels/voice.js` → `src/services/outboundGuard.js` → Kipps Contacts upsert + Campaign Workflow Webhook (`POST /campaign/webhook/{campaign_uuid}/inbound/`, or `/{node_id}/inbound/` when `KIPPS_OUTBOUND_NODE_ID` is set). If the webhook returns a `lead_uuid`, FixMate polls `GET /campaign/leads/{uuid}/workflow-status/`; otherwise it honestly records outcome **`requested`**. Safety defaults stay `MOCK_CALLS=true` and `OUTBOUND_ENABLED=false`, enforcing `OUTBOUND_ALLOWLIST`, `CALL_WINDOW_START`/`END` (`08:00`–`21:00` IST, bypassed only for `safety`), `OUTBOUND_DAILY_CAP` (30/day), simultaneous-call lock, and max 3 attempts with ≥ 10-min spacing (even in `DEMO_MODE` when `MOCK_CALLS=false`).
- **Two Kipps Voicebots:** `FixMate` (inbound) and `FixMate Outbound` (calls out, branching by `next_step`: `collect_schedule`, `visit_check`, `report_progress`, `inform_schedule`, `confirm_resolution`, `escalation_briefing`). See [docs/agent-setup.md](docs/agent-setup.md).
- **Post-call webhook fallback:** If your Kipps Voicebot plan does not support live custom HTTP tool calls, configure `Voicebot.webhook_url` to `POST /api/agent/post_call_webhook` (plain-JSON, idempotent on `call_id` / `room_name`).

### 4. Channel Note (WhatsApp)
The builder has no WhatsApp Business account yet (Meta display-name approval takes 24–72h, error `131037`). FixMate keeps WhatsApp fully implemented behind the shared channel adapter ([src/services/channels/whatsapp.js](src/services/channels/whatsapp.js)) using Kipps' template-send endpoints (`ACTIVE_CHANNEL=whatsapp`). **Voice is the primary channel.** Confirm with `tech@kipps.ai` that Contacts + Voice agent satisfies the dual-channel rule.

---

## Setup & Environment Variables

```bash
npm install
cp .env.example .env
# Edit .env with your MySQL credentials, AGENT_API_KEY, SESSION_SECRET, and KIPPS_API_KEY
npm run db:setup
npm start
```

Open:
- Resident Registration: `http://localhost:3000/register`
- Chief Warden Dashboard: `http://localhost:3000/admin`
- Health Check: `http://localhost:3000/health`

Key environment variables (see [.env.example](.env.example) for the complete list):

| Variable | Description |
|---|---|
| `PORT` / `PUBLIC_URL` | Server port and public base URL used in agent refusal messages |
| `PUBLIC_VOICE_NUMBER` | Optional public voicebot number shown on `/register` (hidden when unset) |
| `DEMO_MODE` | `true` shrinks timers (`24h` → `2 min`, rating `24h` → `3 min`, grace → `1 min`) and enables **Reset demo tickets** |
| `MOCK_CALLS` | `true` (default) logs outbound voice/WA dispatches to `call_logs` instead of calling Kipps |
| `OUTBOUND_ENABLED` | `false` (default) kill switch for live outbound calls |
| `OUTBOUND_ALLOWLIST` | Comma-separated E.164 numbers permitted when `MOCK_CALLS=false` |
| `CALL_WINDOW_START` / `CALL_WINDOW_END` | Allowed IST calling hours (default `08:00`–`21:00`; bypassed only for `safety`) |
| `OUTBOUND_DAILY_CAP` | Max real outbound calls per IST day (default `30`) |
| `ACTIVE_CHANNEL` | `voice` (default) or `whatsapp` |
| `KIPPS_API_KEY` | Your Kipps API key (**never commit `.env`**) |
| `KIPPS_AUTH_PREFIX` | `Authorization` header prefix: **`Api-Key`** (confirmed live; also supports `none`, `Bearer`, `Token`) |
| `KIPPS_OUTBOUND_CAMPAIGN_UUID` | Campaign UUID used when `MOCK_CALLS=false` |
| `AGENT_API_KEY` | Shared secret sent in `x-api-key` header by Kipps tools / webhook |
| `SESSION_SECRET` | Random secret for `express-session` httpOnly cookies |
| `GUARDIAN_HASH_SALT` | Secret salt for HMAC-SHA256 hashing of dropped guardian phone numbers |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | MySQL 8+ connection settings |

---

## Testing & Demos

### Automated Tests
```bash
npm test
```
Runs **61/61 passing tests** (`tests/*.test.js`) covering E.164 normalization, guardian phone blocking, privacy-safe masked ID lookup, CSV import, registration & approval, `KIPPS_AUTH_PREFIX`, voice/WhatsApp channel adapters, outbound safety guards (`OUTBOUND_ENABLED`, `OUTBOUND_ALLOWLIST`, calling window with `safety` bypass, daily cap, 3 attempts / 10-min spacing), `cannot_attend` reassignment, `set_availability`, ticket creation/de-dup/workload balancing, safety escalation, repeat-fault alert wording & cooldown, active-ticket Contact stage sync, retry queue, ownership checks, `post_call_webhook` idempotency, scheduler idempotency, audit-ready call logs, CSV formula-injection escaping, static HTML/JS wiring & CSP hygiene, admin demo reset, and security headers/validation.

### Simulated Replay Demo (`scripts/demo.js`)
> **Note:** `scripts/demo.js` (and `scripts/demo.sh`) runs an **in-memory simulated replay** with a mock DB and mock Kipps client — no MySQL or real Kipps key required. It is ideal for verifying logic locally.

```bash
node scripts/demo.js
# or in bash:
bash scripts/demo.sh
```

### Live Server Demo (`scripts/live-demo.sh`)
Runs the **same end-to-end story against your RUNNING server using `curl`** (writing real MySQL rows and calling real Kipps Contact sync when `KIPPS_API_KEY` is configured):

```bash
BASE_URL=http://localhost:3000 AGENT_API_KEY=your_key bash scripts/live-demo.sh
```

---

## Documentation Index
- [docs/kipps-notes.md](docs/kipps-notes.md) — OpenAPI recon findings, gaps & fallbacks
- [docs/agent-setup.md](docs/agent-setup.md) — Both Kipps voicebot prompts (`FixMate` & `FixMate Outbound`), 8 tool schemas, changed form rows & tunnel setup
- [docs/kipps-dashboard-checklist.md](docs/kipps-dashboard-checklist.md) — Copy-paste Kipps API Function form checklist
- [docs/test-messages.md](docs/test-messages.md) — 15 Hinglish/Hindi/English test utterances
- [docs/security-notes.md](docs/security-notes.md) — Security audit checklist & known limits
- [docs/demo-script.md](docs/demo-script.md) — 5-minute video demo outline
- [DEPLOY.md](DEPLOY.md) — Railway deployment guide (+ [render.yaml](render.yaml))

## Known Limitations
- WhatsApp Business channel is implemented behind an adapter (`ACTIVE_CHANNEL=whatsapp`) but disabled for the demo pending Meta display-name approval (error `131037`).
- Session store uses Express's in-memory store (suited to single-instance demo deployment; use Redis/MySQL sessions for multi-replica scale).
- Resident phone identity trusts carrier/Kipps caller ID in v1 (voice OTP proof-of-possession is an optional future enhancement).
- Kipps OpenAPI lacks a direct `POST /call` endpoint and native Contact `stage` field; FixMate bridges both cleanly via Campaign Workflow Webhook + `stage` `single_select` custom field + mirrored `stage:` tag.

## License
[MIT](LICENSE)
