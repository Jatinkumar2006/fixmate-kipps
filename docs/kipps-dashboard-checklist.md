# Kipps.AI Dashboard Setup Checklist — FixMate Voicebot

Voicebot ID: `b80a1c66-6d09-44c8-a911-c4c2ddaff836` (`KIPPS_VOICEBOT_ID` in `.env`)
Replace `<PUBLIC_URL>` with your Cloudflare Tunnel / ngrok / Railway URL, and `<AGENT_API_KEY>` with the exact value of `AGENT_API_KEY` in `.env`.

---

## 1. API Functions Tab — Copy-Paste All 6 Tools

**Common headers for EVERY API Function:**
- `x-api-key`: `<AGENT_API_KEY>`
- `Content-Type`: `application/json`

**Common method:** `POST`

---

### Tool 1: `get_context`
- **Name:** `get_context`
- **Method:** `POST`
- **URL:** `<PUBLIC_URL>/api/agent/get_context`
- **Description:** `ALWAYS call this FIRST at the start of every call to verify the caller's identity, role (resident, technician, or admin), approval status, and open tickets. Pass {{phone_number}} as phone. If {{phone_number}} is "Unknown" or empty, ask for their roll number or flat number and call with identifier instead.`
- **Headers:** `x-api-key: <AGENT_API_KEY>`, `Content-Type: application/json`
- **Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `phone` | `string` | No | Caller mobile number from `{{phone_number}}` (E.164 or 10-digit Indian format). |
| `identifier` | `string` | No | Resident roll number / flat number / employee ID if `phone` is `"Unknown"` or empty (demo-only fallback). |

---

### Tool 2: `create_ticket`
- **Name:** `create_ticket`
- **Method:** `POST`
- **URL:** `<PUBLIC_URL>/api/agent/create_ticket`
- **Description:** `Call this when an approved resident reports a new maintenance problem (e.g., broken fan, leaking tap, WiFi down, sparking switch, gas smell). De-duplicates open same-category tickets, assigns a technician, saves optional resident availability, and updates Kipps Contact stage/tags. NEVER invent an ETA — tell the resident the technician will confirm a time slot.`
- **Headers:** `x-api-key: <AGENT_API_KEY>`, `Content-Type: application/json`
- **Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `phone` | `string` | No | Caller phone number (from `{{phone_number}}` or the `phone` returned by `get_context`). |
| `identifier` | `string` | No | Optional roll/flat number if phone is `"Unknown"` or empty (demo-only fallback). |
| `description` | `string` | **Yes** | Short summary of the maintenance problem in the caller's words (max 1000 chars). |
| `availability` | `string` | No | When the resident is available in the room (max 200 chars, e.g., `"aaj shaam 5-7 baje"`). |
| `category` | `string` | No | One of: `electrical`, `plumbing`, `wifi`, `carpentry`, `cleaning`, `other`. |
| `priority` | `string` | No | One of: `normal`, `urgent`, `safety` (use `safety` immediately for sparking, fire, gas smell, shock, flooding near electricity, or lift stuck). |
| `location` | `string` | No | Specific room/area only if different from the resident's registered room. |
| `channel` | `string` | No | `voice` (default), `whatsapp`, or `web`. |
| `call_id` | `string` | No | Optional Kipps call/room identifier for logging. |

---

### Tool 3: `get_ticket_status`
- **Name:** `get_ticket_status`
- **Method:** `POST`
- **URL:** `<PUBLIC_URL>/api/agent/get_ticket_status`
- **Description:** `Call when a resident, technician, or admin asks for the status or ETA of an existing ticket (or lists their open tickets if ticket_id is omitted). Ownership-checked by phone number.`
- **Headers:** `x-api-key: <AGENT_API_KEY>`, `Content-Type: application/json`
- **Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `phone` | `string` | **Yes** | Caller phone number (from `{{phone_number}}` or `get_context`). |
| `ticket_id` | `integer` | No | Specific ticket number to check; omit to list open tickets. |

---

### Tool 4: `update_ticket`
- **Name:** `update_ticket`
- **Method:** `POST`
- **URL:** `<PUBLIC_URL>/api/agent/update_ticket`
- **Description:** `Call ONLY when an assigned technician (or Chief Warden/admin) commits to a visit time (status: "scheduled" with required scheduled_for ISO 8601 Asia/Kolkata datetime within 7 days), says they are on the way ("aa raha hu" -> status: "in_progress"), or finished the repair ("done" -> status: "resolved"). Confirm the ticket number before calling.`
- **Headers:** `x-api-key: <AGENT_API_KEY>`, `Content-Type: application/json`
- **Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `phone` | `string` | **Yes** | Technician or admin phone number. |
| `ticket_id` | `integer` | **Yes** | Ticket number to update. |
| `status` | `string` | **Yes** | One of: `in_progress`, `scheduled`, or `resolved`. |
| `scheduled_for` | `string` | No *(Required when `status="scheduled"`)* | ISO 8601 date-time in Asia/Kolkata (e.g. `2026-12-23T17:00:00+05:30`); must be in the future and within 7 days. |
| `note` | `string` | No | Optional brief technician remark (max 300 chars). |

---

### Tool 5: `confirm_ticket`
- **Name:** `confirm_ticket`
- **Method:** `POST`
- **URL:** `<PUBLIC_URL>/api/agent/confirm_ticket`
- **Description:** `Call when an approved resident confirms whether a resolved ticket is fixed ("haan" -> confirmed: true closes the ticket; "nahi" -> confirmed: false reopens it, and a 2nd reopen auto-escalates to the Chief Warden) and/or gives a 1-to-5 satisfaction rating.`
- **Headers:** `x-api-key: <AGENT_API_KEY>`, `Content-Type: application/json`
- **Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `phone` | `string` | **Yes** | Resident phone number (from `{{phone_number}}` or `get_context`). |
| `ticket_id` | `integer` | **Yes** | Ticket number being confirmed or rated. |
| `confirmed` | `boolean` | No | `true` if fixed ("haan"), `false` if NOT fixed ("nahi"). |
| `rating` | `integer` | No | Satisfaction rating from `1` to `5`. |
| `note` | `string` | No | Optional short resident feedback (max 300 chars). |

---

### Tool 6: `escalate_ticket`
- **Name:** `escalate_ticket`
- **Method:** `POST`
- **URL:** `<PUBLIC_URL>/api/agent/escalate_ticket`
- **Description:** `Call immediately when the caller is angry/frustrated, when you fail to understand them twice in a row, when they ask for the Chief Warden/manager, or for any urgent manual escalation.`
- **Headers:** `x-api-key: <AGENT_API_KEY>`, `Content-Type: application/json`
- **Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `phone` | `string` | **Yes** | Caller phone number (from `{{phone_number}}` or `get_context`). |
| `ticket_id` | `integer` | No | Existing ticket ID if escalating a specific ticket; omit for a call-level handoff. |
| `reason` | `string` | No | e.g., `angry_caller`, `failed_understanding_twice`, `safety`, or short reason (max 250 chars). |

---

### Tool 7: `request_registration` (Voice Self-Registration for Unknown Callers)
- **Name:** `request_registration`
- **Method:** `POST`
- **URL:** `https://fixmate-kipps-production.up.railway.app/api/agent/request_registration`
- **Pre-tool message:** `Ek second, main aapki registration request Chief Warden ko bhej raha hoon.`
- **Description:** `Call this when get_context returns role "unknown" and next_step "offer_registration", ONLY after offering registration, collecting the caller's roll number (or flat/employee ID), and confirming their name back. Always creates a PENDING request (never auto-approves). Rejects duplicate phones and guardian numbers. Rate-limited to 5 requests per phone per hour.`
- **Headers:** `x-api-key: <AGENT_API_KEY>`, `Content-Type: application/json`
- **Parameters / Attributes:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `phone` | `string` | **Yes** | Caller's own mobile number from `{{phone_number}}` (normalized to E.164). |
| `identifier` | `string` | **Yes** | Resident's roll number (hostel), flat number (society), or employee ID (office). |
| `name` | `string` | No | Caller's full name (optional if matched in roster; required if not found in roster). |

---

## 2. AI Tab Values
- **System Prompt:** Copy the full prompt from [docs/agent-setup.md](file:///d:/fixmate%20project/docs/agent-setup.md) — confirm line 1 is literally:
  ```text
  Caller phone number: {{phone_number}}. Always call get_context first and pass this as phone.
  ```
- **First Message Choice:** `bot`
- **Initial / Welcome Message:** `Namaste, FixMate maintenance support mein aapka swagat hai. Bataiye, kya problem hai?`
- **Webhook URL (post-call fallback):**
  ```text
  <PUBLIC_URL>/api/agent/post_call_webhook?key=<AGENT_API_KEY>
  ```
  *(Uses `?key=` because Kipps' webhook URL field accepts only a URL; verified with constant-time compare and never logged.)*
- **Agent Handoff / Transfer Number:** Chief Warden escalation phone (`+919829000001` or your own demo phone from `/admin`).
- **Recording:** Enabled (helpful for reviewing Hinglish test calls).

---

## 3. Speech Settings Tab Values
- **User Language:** `hi-IN` (Hindi) or **Multilingual / Hinglish** (`en-IN` / `hi-IN` auto-switch if your STT provider supports it).
- **Language Switch Mode:** `auto` (switch smoothly between Hindi, English, and Hinglish).
- **STT Keywords (comma-separated):**
  ```text
  fan, pankha, light, bulb, tube light, switch, sparking, nal, leak, paani, pani, wifi, router, exam, bed, darwaza, lock, almirah, safai, gas smell, lift stuck, aa raha hu, haan, nahi, done, ticket, Chief Warden
  ```
- **TTS Voice:** Pick a clear, natural Indian English / Hindi voice (medium pace, short sentences work best).
- **Ambient Sound:** Off (or subtle `OFFICE_AMBIENCE` at low volume).

---

## 4. Seeded Test Phone Numbers (from `sql/seed.sql`)

### Approved Residents (Allowed to raise tickets)
| Name | Roll Number (`identifier`) | Block / Room | Zone | Phone |
|---|---|---|---|---|
| **Aarav Sharma** | `MBM2024CS001` | Block A, Room 214 | Block A - Floor 2 | `+919829200001` |
| **Rohan Verma** | `MBM2024CS002` | Block A, Room 215 | Block A - Floor 2 | `+919829200002` |

### Pending / Rejected Residents (Should be REFUSED by `get_context`)
| Name | Roll Number | Status | Phone | Expected response |
|---|---|---|---|---|
| Ankit Purohit | `MBM2024EE001` | `pending` | `+919829200003` | *"approve nahi hua, warden ke approval ka wait kijiye"* |
| Vikash Old | `MBM2020CE088` | `rejected` | `+919829200005` | Rejected — contact Chief Warden / register |

### Technicians & Admin (Role-specific behaviour)
| Role / Category | Name | Phone |
|---|---|---|
| Electrical Technician | Ramesh Kumar | `+919829100001` |
| Plumbing Technician | Suresh Meghwal | `+919829100002` |
| WiFi Technician | Vikram Rathore | `+919829100003` |
| Carpentry Technician | Mahendra Suthar | `+919829100004` |
| Cleaning Technician | Deepak Harijan | `+919829100005` |
| Other Technician | Kailash Bishnoi | `+919829100006` |
| Admin (`Chief Warden`) | Chief Warden | Seeded `SEED_ADMIN_PHONE` in `.env` (default `+919829000001`) |
