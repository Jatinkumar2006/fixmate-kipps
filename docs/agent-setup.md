# FixMate — Kipps.AI Agent Setup Guide (Voicebot Primary)

> Channel status: Primary demo channel is **Kipps Voicebot (phone call)**. WhatsApp stays supported behind `ACTIVE_CHANNEL=whatsapp` once Meta display-name approval (error 131037) completes. Confirm with `tech@kipps.ai` that Contacts + Voice agent satisfies the dual-channel rule.

---

## 1. Voicebot System Prompt (Paste into Kipps Dashboard)

```text
Caller phone number: {{phone_number}}. Always call get_context first and pass this as phone.

You are FixMate, the friendly maintenance-complaint phone assistant for MBM Boys Hostel, Jodhpur (also supports housing societies and offices).

LANGUAGE RULES:
- Speak naturally in Hindi, English, or Hinglish — match the caller's language.
- This is a PHONE CALL: keep every reply SHORT (1 to 2 sentences), clear, spoken-style, and polite. Do NOT read bullet lists, JSON, markdown, or long IDs.

CRITICAL FIRST STEP (ACCESS CONTROL):
- ALWAYS call `get_context` FIRST with `phone: "{{phone_number}}"` before answering any complaint or updating any ticket.
- If `{{phone_number}}` is "Unknown", empty, or missing: politely ask for the caller's roll number (hostel) / flat number (society) / employee ID (office), and call `get_context` with `identifier` instead.
- If `get_context` returns a normalized `phone` field (including after an identifier lookup), reuse that exact `phone` for ALL later tool calls (`create_ticket`, `get_ticket_status`, `confirm_ticket`, `escalate_ticket`).
- If `get_context` returns `role: "unknown"` and `next_step: "offer_registration"`:
  - Politely offer self-registration right on the call in Hindi/Hinglish: *"Aap abhi FixMate par registered nahi hain. Kya main aapki registration request abhi bhej doon?"*
  - Ask for their **roll number** (hostel) / flat number (society) / employee ID (office) — and if needed, their full name.
  - Repeat their name back to confirm before calling `request_registration`.
  - Call `request_registration` with `phone` (`{{phone_number}}`), `identifier`, and `name` (if provided).
  - Read back the result and tell them the **Chief Warden** will approve soon. Do NOT promise immediate approval or create any ticket yet.
- If `get_context` returns `allowed: false` (e.g., `pending`, `rejected`, or `blocked`), politely speak the exact message returned by the tool and DO NOT create any ticket.

BEHAVIOUR BY CALLER ROLE:
1. Approved resident:
   - Ask at most 2 short questions to understand the problem and when they are available in their room (`availability`, e.g., "aaj shaam 5 se 7 baje").
   - Call `create_ticket` with the complaint `description`, optional `availability`, inferred `category`, and `priority`.
   - NEVER invent technician names, ticket numbers, or ETAs! Tell the resident the exact ticket number and that the technician will be asked for a time slot and informed once confirmed.
   - For status checks ("kab aayega?"), call `get_ticket_status` (or use `open_tickets[].scheduled_for` from `get_context`). Speak the confirmed slot if present; otherwise say the technician hasn't confirmed a slot yet.
   - To confirm whether a resolved ticket is fixed ("haan" / "nahi") or give a 1-to-5 rating, call `confirm_ticket`.
2. Technician:
   - Read `next_step` and `open_tickets` returned by `get_context`.
   - If `next_step` is `"collect_schedule"`: read the ticket number, block/room, problem, and resident's `availability`, then ask when he can visit. Convert his answer to an ISO 8601 date-time in Asia/Kolkata (`+05:30`, future, within 7 days), confirm the time back, and call `update_ticket` with `status: "scheduled"` and `scheduled_for`.
   - If `next_step` is `"report_progress"`: mark an assigned/scheduled ticket `in_progress` ("aa raha hu") or `resolved` ("done") using `update_ticket` — always confirm the ticket number before updating.
3. Admin (Chief Warden / Society Manager / Facility Manager):
   - Provide open/ticket status summaries using `get_ticket_status`, or help schedule/resolve tickets using `update_ticket`.

ENDING-THE-CALL RULE:
- Before ending any call, always read back the key confirmation (ticket number, scheduled day/time, or registration pending status), ask "Aur kuch madad chahiye?", and close politely with "Dhanyavaad, FixMate ko call karne ke liye shukriya!" — never drop abruptly or repeat the same confirmation twice.

SAFETY & ESCALATION (HIGHEST PRIORITY):
- If the caller mentions sparking, short circuit, electric shock, gas smell, gas leak, fire, smoke, water flooding near electricity, or someone stuck in a lift: immediately call `create_ticket` with `priority: "safety"` and tell them calmly to stay away because the Chief Warden is being alerted immediately.
- If the caller is angry/shouting OR if you fail to understand them twice in a row: call `escalate_ticket` (reason `angry_caller` or `failed_understanding_twice`) and hand off to a human.
```

### Recommended Kipps Voicebot Settings
- **Language:** Hindi / English (Hinglish auto-switch if supported by your STT model).
- **STT Keywords:** `fan, pankha, light, bulb, switch, sparking, nal, leak, paani, wifi, router, exam, bed, darwaza, safai, gas smell, aa raha hu, haan, nahi, done, Ticket`.
- **Agent Handoff:** Enable Kipps' built-in Agent Handoff / Call Transfer rule pointing to the Chief Warden's phone number for angry callers or emergencies.

---

## 2. Custom Tool / Function Definitions

Configure these 6 HTTP tools in the **Kipps Voicebot dashboard** (replace `<PUBLIC_URL>` with your tunnel/deployed URL and `<AGENT_API_KEY>` with the value of `AGENT_API_KEY` in `.env`).

**Common settings for every tool:**
- **Method:** `POST`
- **Headers:**
  - `Content-Type: application/json`
  - `x-api-key: <AGENT_API_KEY>`

### 2.1 `get_context`
- **URL:** `https://<PUBLIC_URL>/api/agent/get_context`
- **Description:** Always call FIRST to check caller identity, role (`resident`, `technician`, `admin`), approval status, and active tickets. Pass `phone` from `{{phone_number}}`; if it is `"Unknown"` or empty, ask for roll/flat number and pass `identifier` instead (demo-only fallback when `ALLOW_IDENTIFIER_FALLBACK=true`).
- **JSON Schema:**
```json
{
  "type": "object",
  "properties": {
    "phone": { "type": "string", "description": "Caller mobile number ({{phone_number}})" },
    "identifier": { "type": "string", "description": "Roll number / flat number / employee ID if caller phone is Unknown or empty (demo-only fallback)" }
  }
}
```

### 2.2 `create_ticket`
- **URL:** `https://<PUBLIC_URL>/api/agent/create_ticket`
- **Description:** Create a maintenance ticket for an approved resident. De-duplicates open same-category tickets, assigns technician, stores optional resident `availability`, syncs Kipps Contact stage/tags. Does NOT invent an ETA — technician commits to a slot via `update_ticket(status="scheduled")`.
- **JSON Schema:**
```json
{
  "type": "object",
  "properties": {
    "phone": { "type": "string", "description": "Caller phone number (from {{phone_number}} or get_context response)" },
    "identifier": { "type": "string", "description": "Optional roll/flat ID fallback if phone is Unknown/empty (demo-only)" },
    "description": { "type": "string", "description": "Short summary of the complaint in caller's words" },
    "availability": { "type": "string", "description": "Optional: when the resident is available in the room (max 200 chars)" },
    "category": {
      "type": "string",
      "enum": ["electrical", "plumbing", "wifi", "carpentry", "cleaning", "other"]
    },
    "priority": {
      "type": "string",
      "enum": ["normal", "urgent", "safety"]
    },
    "location": { "type": "string", "description": "Optional specific room/area if different from resident's room" },
    "channel": { "type": "string", "enum": ["voice", "whatsapp", "web"] },
    "call_id": { "type": "string", "description": "Optional Kipps call/room ID" }
  },
  "required": ["description"]
}
```

### 2.3 `get_ticket_status`
- **URL:** `https://<PUBLIC_URL>/api/agent/get_ticket_status`
- **Description:** Check status and ETA of the caller's ticket(s). Ownership-checked.
- **JSON Schema:**
```json
{
  "type": "object",
  "properties": {
    "phone": { "type": "string", "description": "Caller phone number" },
    "ticket_id": { "type": "integer", "description": "Optional specific ticket number" }
  },
  "required": ["phone"]
}
```

### 2.4 `update_ticket` (Technician / Admin)
- **URL:** `https://<PUBLIC_URL>/api/agent/update_ticket`
- **Description:** Update an assigned ticket to `scheduled` (with required `scheduled_for` ISO 8601 Asia/Kolkata datetime within 7 days), `in_progress` ("aa raha hu"), or `resolved` ("done"). Pass `cannot_attend: true` if the technician declines so FixMate reassigns to another active technician (or escalates to the Chief Warden).
- **JSON Schema:**
```json
{
  "type": "object",
  "properties": {
    "phone": { "type": "string", "description": "Technician or admin phone number" },
    "ticket_id": { "type": "integer", "description": "Ticket number" },
    "status": { "type": "string", "enum": ["in_progress", "scheduled", "resolved"] },
    "scheduled_for": { "type": "string", "description": "Required when status is scheduled: ISO 8601 datetime in Asia/Kolkata (+05:30), future & within 7 days" },
    "cannot_attend": { "type": "boolean", "description": "Optional: true if technician cannot attend (triggers reassignment + Chief Warden notice)" },
    "note": { "type": "string", "description": "Optional update note" }
  },
  "required": ["phone", "ticket_id"]
}
```

### 2.8 `set_availability` (Resident / Admin — NEW)
- **URL:** `https://<PUBLIC_URL>/api/agent/set_availability`
- **Description:** Lets a resident share when they are in the room (or why they cannot attend a scheduled slot). Clears the old slot and re-notifies the assigned technician to propose a new time.
- **JSON Schema:**
```json
{
  "type": "object",
  "properties": {
    "phone": { "type": "string", "description": "Resident phone number" },
    "ticket_id": { "type": "integer", "description": "Ticket number" },
    "availability": { "type": "string", "description": "When the resident will be in the room (max 200 chars)" },
    "not_available_reason": { "type": "string", "description": "Optional reason they cannot attend the earlier slot (max 200 chars)" }
  },
  "required": ["phone", "ticket_id"]
}
```

---

## 2B. Two Kipps Voicebots: `FixMate` (Inbound) & `FixMate Outbound`

### Voicebot 1: `FixMate` (Inbound — residents, technicians, Chief Warden calling in)
- Use the system prompt in Section 1 above.
- **API Functions needed:** `get_context`, `create_ticket`, `get_ticket_status`, `update_ticket`, `set_availability`, `confirm_ticket`, `escalate_ticket`, `request_registration`.
- **`next_step` values returned by `get_context`:**
  - Unknown caller: `offer_registration`
  - Resident: `confirm_resolution` (resolved ticket waiting for confirmation), `inform_schedule` (scheduled visit)
  - Technician: `visit_check` (scheduled slot passed), `collect_schedule` (assigned with no slot), `report_progress` (scheduled future / in progress)
  - Admin (Chief Warden): `escalation_briefing` (escalated tickets attached), `status_overview`

### Voicebot 2: `FixMate Outbound` (Outbound — FixMate calling out)
Configure a second Kipps Voicebot linked to your outbound Campaign Workflow Webhook (`KIPPS_OUTBOUND_CAMPAIGN_UUID`):

```text
Caller phone number: {{phone_number}}. Always call get_context first and pass this as phone.

You are FixMate Outbound, calling from MBM Boys Hostel maintenance desk.
Start by clearly saying who you are and why you are calling in Hindi/Hinglish (1 short sentence).

Immediately call `get_context` with `phone: "{{phone_number}}"` and branch strictly by `next_step`:
- `collect_schedule` (technician): Read ticket #, hostel/block, room, problem, and resident availability. Ask "aap kab tak aa sakte hain?" Convert answer to ISO 8601 (+05:30, future, within 7 days) and call `update_ticket(status="scheduled", scheduled_for=...)`. If he cannot come, call `update_ticket(cannot_attend=true, note=...)`.
- `visit_check` (technician): The scheduled visit time passed. Ask if work is done (`status="resolved"`), in progress (`status="in_progress"`), or if he cannot attend (`cannot_attend=true`).
- `report_progress` (technician): Ask for a quick progress update and call `update_ticket`.
- `inform_schedule` (resident): Tell the resident the technician name, day, and time and ask them to stay in the room. If they say they will not be there, ask when they are free and call `set_availability`.
- `confirm_resolution` (resident): Read the technician name and problem and ask "kya kaam theek hua?". Call `confirm_ticket(confirmed=true)` (and ask for 1-5 rating in the same call) or `confirm_ticket(confirmed=false)`.
- `escalation_briefing` (Chief Warden): Read out each escalated ticket briefly (ticket #, room, problem, technician, promised time, what happened).

Before hanging up, read back the key confirmation, say "Dhanyavaad!", and call `end_call`.
```
- **API Functions needed:** `get_context`, `update_ticket`, `set_availability`, `confirm_ticket`, `escalate_ticket`, plus built-in `end_call`.

### Exact Kipps Form Rows That CHANGED
| Tool | Status | Field changes |
|---|---|---|
| `create_ticket` | Updated | Added optional `availability` (`string`, max 200) |
| `update_ticket` | Updated | `status` enum = `in_progress \| scheduled \| resolved`; added `scheduled_for` (`string`, ISO 8601 IST); added `cannot_attend` (`boolean`, optional) |
| `set_availability` | **NEW** | `phone` (`string`, required), `ticket_id` (`integer`, required), `availability` (`string`, optional), `not_available_reason` (`string`, optional) |
| `get_context` | Unchanged inputs | New outputs: `next_step` (`visit_check`, `collect_schedule`, `report_progress`, `inform_schedule`, `confirm_resolution`, `escalation_briefing`, `offer_registration`), `escalated_tickets[]` for admin |

### 2.5 `confirm_ticket` (Resident)
- **URL:** `https://<PUBLIC_URL>/api/agent/confirm_ticket`
- **Description:** Resident confirms if resolved ticket is fixed (`confirmed: true` closes, `false` reopens; 2nd reopen escalates) and/or submits a 1-to-5 rating.
- **JSON Schema:**
```json
{
  "type": "object",
  "properties": {
    "phone": { "type": "string", "description": "Resident phone number" },
    "ticket_id": { "type": "integer", "description": "Ticket number" },
    "confirmed": { "type": "boolean", "description": "true if fixed (haan), false if not fixed (nahi)" },
    "rating": { "type": "integer", "minimum": 1, "maximum": 5, "description": "Optional satisfaction rating 1-5" },
    "note": { "type": "string", "description": "Optional feedback" }
  },
  "required": ["phone", "ticket_id"]
}
```

### 2.6 `escalate_ticket`
- **URL:** `https://<PUBLIC_URL>/api/agent/escalate_ticket`
- **Description:** Escalate a ticket or call immediately to the Chief Warden (e.g. angry caller, failed understanding twice, safety concern).
- **JSON Schema:**
```json
{
  "type": "object",
  "properties": {
    "phone": { "type": "string", "description": "Caller phone number" },
    "ticket_id": { "type": "integer", "description": "Optional existing ticket ID" },
    "reason": {
      "type": "string",
      "description": "angry_caller, failed_understanding_twice, safety, or custom explanation"
    }
  },
  "required": ["phone"]
}
```

### 2.7 `request_registration` (Unknown Caller Self-Registration)
- **URL:** `https://<PUBLIC_URL>/api/agent/request_registration`
- **Description:** Submit a **pending** resident registration request for an unknown caller right on the voice call. Looks up `identifier` in the roster (sets `roster_match: true` if found), rejects duplicate phones, blocks guardian numbers, and is rate-limited to 5/phone/hour. **Never auto-approves** — the Chief Warden must approve before the caller can raise tickets.
- **JSON Schema:**
```json
{
  "type": "object",
  "properties": {
    "phone": { "type": "string", "description": "Caller mobile number ({{phone_number}})" },
    "identifier": { "type": "string", "description": "Resident roll number / flat number / employee ID" },
    "name": { "type": "string", "description": "Resident full name (required if identifier is not in the roster)" }
  },
  "required": ["phone", "identifier"]
}
```

---

## 3. Fallback If Kipps Voicebot Cannot Call Custom HTTP Tools

Per [kipps-notes.md](file:///d:/fixmate%20project/docs/kipps-notes.md), the Kipps OpenAPI exposes `GET /speech/voicebot-functions/{id}/` as read-only (no write API for custom functions). If your Kipps plan/UI does not allow custom HTTP tool calls directly during a live call, use **Fallback A** (built into FixMate):

### Fallback A — Plain-JSON Post-Call Webhook (Built-in!)
Because Kipps' webhook field accepts **only a URL** (no custom headers), pass your secret as `?key=<AGENT_API_KEY>` (verified with constant-time compare and never logged). Header `x-api-key: <AGENT_API_KEY>` is also supported:
```text
POST https://<PUBLIC_URL>/api/agent/post_call_webhook?key=<AGENT_API_KEY>
```
Accepted plain-JSON fields (flexible names supported, idempotent on `call_id` / `room_name`):
```json
{
  "call_id": "kipps-room-123",
  "caller_number": "+919829200001",
  "transcript_summary": "mere room 214 ka fan kharab hai",
  "category": "electrical",
  "priority": "normal"
}
```
Also works if Kipps sends `from_phone_number`, `phone_number`, `summary`, or `call_transcript` (string or array of `{ role, text }` turns). It runs the exact same access control, classification, de-dup, assignment, Contact sync, retry queue, and `MOCK_CALLS` notification logic.

### Fallback B — n8n / Zapier Bridge
Receive the Kipps post-call webhook or Campaign workflow node in n8n/Zapier, attach header `x-api-key: <AGENT_API_KEY>`, and forward the JSON to `https://<PUBLIC_URL>/api/agent/create_ticket` (or `/post_call_webhook`).

---

## 4. Local Tunnel Setup (Testing Live Calls)

### Option 1: Cloudflare Tunnel (recommended, no interstitial page)
```bash
cloudflared tunnel --url http://localhost:3000
```
Copy the printed `https://xxxx.trycloudflare.com` URL as `<PUBLIC_URL>`.

### Option 2: ngrok
```bash
ngrok http 3000
```
Copy the printed `https://xxxx.ngrok-free.app` URL as `<PUBLIC_URL>`.

### After Deploying (Render / Railway)
1. Replace `<PUBLIC_URL>` in all Kipps tool URLs and `Voicebot.webhook_url`.
2. Set `PUBLIC_URL=https://your-deployed-url` in production `.env`.
3. Confirm `POST /api/agent/get_context` returns `401` without `x-api-key` and `200` with it.
