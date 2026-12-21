# FixMate: Master Prompt for Antigravity

> How to use: create an empty folder `fixmate-kipps`, open it in Antigravity, save this file in the root as `AGENTS.md`
> (Antigravity reads it as project rules), also drop in `docs/kipps-openapi.yaml`.
> Then tell the agent: **"Read AGENTS.md fully. Start with PHASE 0 only. Stop after each phase and show me proof."**
> Never paste your real Kipps key in chat. It lives only in `.env`.

---

## 1. What we are building

**FixMate** is a maintenance-complaint system for Indian hostels, housing societies and offices.

Today: resident tells guard/warden by word of mouth, who tells a technician, who comes whenever. No ticket, no deadline, no visibility, repeated faults go unnoticed.

FixMate makes it a tracked workflow:

1. A **resident registers on a website** (hostel: roll no + room; society: building + flat no) with their own contact number.
2. The **admin (Chief Warden / Society Manager) approves** the resident. Only approved numbers can use the agent.
3. The approved resident **calls (voice agent) or messages (WhatsApp agent, if available)** in Hindi, English or Hinglish.
4. The AI understands the complaint, **creates a ticket**, picks category and priority, **assigns the right technician**, and tells the resident an ETA.
5. If the technician is late: **reminder, then escalation** to the admin with full history, and a **voice call fallback**.
6. Technician marks done, resident confirms, next-day **rating check-in**.
7. **Repeated faults** in the same zone and category are detected and flagged to the admin.

Hackathon: **Kipps.AI Agentic AI Hackathon Season 2**, track **Customer Support**.
**Submission deadline: 23 Dec 2026, 11:59 PM IST** (extended). Demo project: **MBM Boys Hostel, Jodhpur**.

### Judging criteria (design for these)
Problem clarity, workflow depth (automation steps + decision logic), meaningful use of BOTH Kipps Contacts and the Kipps agent, feasibility, escalation/handoff design. Bonus: Indian language support, and reporting real security bugs on the Kipps platform.

### Hard rules from Kipps
- Workflow must use **Kipps Contacts (CMS)** plus a **Kipps agent**, via direct API or n8n/Zapier.
- Minimum **3 automated steps**: SAVE, ACTION, FOLLOW-UP. Single-turn bots do not qualify.
- Stay in the Customer Support track. Original work built in the hackathon window.
- Submission: working demo, video (max 5 min), public GitHub repo with README explaining how Kipps.AI is used. Bonus: architecture image.

### Channel situation (important)
The builder has **no WhatsApp Business account**, and Kipps itself suggested the **voice call assistant** as the alternative. So:
- **Primary channel for the demo = Kipps Voicebot (phone call)**, inbound and outbound.
- **WhatsApp stays supported behind a channel adapter**, so it works the moment a number is approved (Meta display-name approval takes 24 to 72 hours, error 131037). Do not block on it.
- The builder should confirm with tech@kipps.ai that Contacts + Voice agent satisfies the "dual-channel" rule. Mention this in the README.

---

## 2. Stack

Node.js + Express, MySQL (mysql2), node-cron, axios, dotenv, helmet, express-rate-limit, bcrypt, express-session or JWT in httpOnly cookie.
Frontend: React + Vite (or plain HTML if faster), mobile friendly, light and colourful.
Name the manager role **"Chief Warden"** for hostels (label configurable per property: "Society Manager", "Facility Manager"). No greetings or personal names for the manager in UI text.

## 3. Rules for you (the AI)

1. **Never invent Kipps endpoints.** Read `docs/kipps-openapi.yaml` (from `https://backend.kipps.ai/api/schema/`, docs at `https://backend.kipps.ai/api/docs/`). If a capability does not exist, say so and propose a fallback (n8n/Zapier step, or a Kipps dashboard setting).
2. All Kipps calls live in `src/services/kipps.js` only. Channels (voice, whatsapp) sit behind `src/services/channels/{voice,whatsapp}.js` with the same interface.
3. Business rules (deadlines, priority, technician choice, thresholds) live in `src/utils/rules.js`, never inside prompts.
4. Secrets only in `.env`. Never print, log or commit a key. `.env` is in `.gitignore` before the first commit. Provide `.env.example`.
5. Normalize all phones to E.164 (`+91XXXXXXXXXX`) via `src/utils/phone.js`.
6. `DEMO_MODE=true` shrinks timers (24h becomes 2 min) so escalation can be shown live.
7. **Tickets and full history live in MySQL.** The **Kipps Contact holds the current stage, tags and custom fields** of the person.
8. After each task: run tests, show output, commit with a clear message. Explain each change in 3 to 5 lines so I can present it.
9. Ask before adding any dependency or changing the plan.
10. Commits must stay inside the hackathon window (no backdating).

## 4. Domain model

Roles: `resident`, `technician`, `admin` (Chief Warden).
Property types: `hostel`, `society`, `office`.
Categories: electrical, plumbing, wifi, carpentry, cleaning, other.
Priority: `normal` (24h), `urgent` (4h), `safety` (escalate immediately: sparking, gas smell, fire, flooding near electricity, lift stuck with a person).
Ticket status: open, assigned, in_progress, resolved, closed, reopened, escalated.
Contact stage pipeline in Kipps: New complaint, Assigned, In progress, Resolved, Closed, Reopened, Escalated.
Registration status: `pending`, `approved`, `rejected`, `blocked`.
Repeat fault: 3+ tickets, same property + zone + category, within 30 days: tag `repeat-zone` and alert admin once per 7 days.
Escalate to admin when: safety, overdue after reminder + grace, reopened twice, angry caller, agent failed to understand twice.

### Tables (MySQL)
- `properties(id, name, type, admin_label, admin_phone)`
- `users(id, property_id, role, name, phone UNIQUE, password_hash NULL, status, created_at)` for admins and technicians who log in
- `residents(id, property_id, name, phone UNIQUE, identifier, block_or_building, room_or_flat, zone, status, rejection_reason, approved_by, approved_at, kipps_contact_id, created_at)`
  - `identifier` = roll number (hostel) or flat number (society) or employee ID (office)
- `roster(id, property_id, identifier, name, block_or_building, room_or_flat, zone, department_or_year)` the **preloaded official data** (college admission list / society member list). **No phone numbers from parents are used for login.**
- `staff(id, property_id, name, phone UNIQUE, category, active, kipps_contact_id)` technicians
- `tickets(id, property_id, resident_id, location, zone, category, priority, description, channel, status, assigned_to, due_at, reminder_sent_at, escalated_at, resolved_at, reopen_count, rating, created_at)`
- `ticket_events(id, ticket_id, event_type, note, created_at)`
- `call_logs(id, ticket_id, phone, direction, kipps_call_id, outcome, created_at)`
- `audit_log(id, actor_id, action, target, created_at)`
- Indexes: `(property_id, zone, category, created_at)`, `(status, due_at)`, `residents(phone)`, `roster(property_id, identifier)`.

---

## 5. Registration + approval portal (new, core feature)

### 5.1 Resident registration page `/register`
Fields depend on property type (dropdown at the top, property list from DB):
- **Hostel:** full name, roll number, hostel/block, room number, **own mobile number** (with a clear note: "Use your own number, not your parents'").
- **Society:** full name, building/tower, flat number, mobile number.
- **Office:** full name, employee ID, floor/desk, mobile number.

Logic on submit:
1. Validate and normalize phone. Reject duplicates (one phone = one resident).
2. Look up `roster` by (property, identifier).
   - **Match found:** pre-fill name, block, room, zone from the roster, show them to the user to confirm, create resident with `status=pending`, flag `roster_match=true` (admin sees a green "Verified against college data" badge).
   - **Not in roster (new user or data missing):** still create `pending`, flag `roster_match=false` (admin sees an orange "Manual check needed" badge).
3. **Parent number problem:** if the submitted phone equals any phone stored in an imported roster column marked `guardian_phone`, or the user ticks nothing but the number looks like a known parent number, **block the submission** with the message "This looks like a guardian's number. Please enter your own number." Imported roster files must **never** store parent numbers in `roster`; during CSV import drop the guardian column and keep only a hashed set `guardian_phone_hashes` used purely for this check.
4. Show "Request sent. You will get access once the Chief Warden approves." Optional stretch: a voice-call OTP via Kipps to prove the user owns the number.

### 5.2 Admin console `/admin` (login required)
- Pending queue with filters (roster match, block, date). Actions: **Approve**, **Reject (with reason)**, **Edit details then approve**, **Block**.
- Bulk approve for roster-matched residents.
- **CSV import** for the roster (columns: identifier, name, block, room, zone, optional department/year). Drop guardian phone columns as described above. Show an import summary.
- Manage technicians (name, phone, category) and the admin phone used for escalations.
- **On approve (this is the SAVE automation):** upsert a **Kipps Contact** (name, phone, custom fields: role, property, block, room, zone, identifier; tag `approved-resident`; stage `Registered`), write `audit_log`, and optionally send a confirmation by voice call or WhatsApp: "FixMate active ho gaya. Kisi bhi problem ke liye is number pe call kijiye."
- On reject/block: update Contact tag (`rejected` or `blocked`), the agent will refuse that caller.

### 5.3 Access control for the agent (critical)
Every agent tool call first resolves the caller phone:
- `approved` resident: allowed.
- `pending`: agent says "Aapka registration abhi approve nahi hua, warden ke approval ka wait kijiye."
- unknown / rejected / blocked: agent says to register at the website (URL in env `PUBLIC_URL`) and creates nothing.
- Technicians and the admin are recognized from `staff` / `users`, and get role-specific behaviour (see 7).

### 5.4 Auth for the portal
Admin and technician login: phone/email + password (bcrypt), rate-limited, httpOnly cookie, CSRF-safe. Residents do **not** need a password in v1 (their phone identity is used by the agent); optional resident status page `/status?phone=` protected by a short-lived token. Seed one admin for the demo.

---

## 6. Voice and WhatsApp agent behaviour

Configure the agent in the Kipps dashboard (voicebot first). Generate `docs/agent-setup.md` containing:

- **System prompt**: Hindi, English and Hinglish; short, friendly, spoken-style sentences (voice!); **always call `get_context` first**; ask at most 2 questions; never invent times or names; read back the ticket number and ETA; safety words trigger priority `safety`; hand off to a human for an angry caller or after 2 failed understandings.
- **Tools / function calls** (name, URL, method, headers `x-api-key`, JSON schema): `get_context`, `create_ticket`, `get_ticket_status`, `update_ticket` (technician), `confirm_ticket` (resident), `escalate_ticket`.
- If Kipps agent tools cannot call external APIs, document the fallback (webhook after call, or n8n/Zapier bridging) after reading the schema. Say so honestly.
- **Ngrok or Cloudflare Tunnel** instructions for local testing, and the final deployed URL.
- 15 Hinglish test utterances in `docs/test-messages.md` with expected category and priority, for example: "mere room ka fan kharab hai", "bathroom ka nal leak ho raha hai", "wifi nahi chal raha kal exam hai", "switch se sparking ho rahi hai", "paani nahi aa raha", "bed toot gaya", "corridor mein light nahi hai", "mess ka gas smell aa raha hai".

## 7. Workflow (this is what gets judged)

**A. SAVE**: on resident approval and on each ticket, upsert the Kipps Contact with fields (room, zone, last_ticket_id, category, priority) and tags (category, priority, `approved-resident`).

**B. AI ACTION**: caller speaks, agent calls `create_ticket`. Backend classifies category and priority (rules + the LLM output), de-duplicates (same resident, same open category returns the existing ticket), picks the technician by category and workload, computes `due_at`, sets Contact stage `Assigned`, and **notifies the technician** (outbound call or WhatsApp: "Ticket 42, urgent, Room 214, fan not working. Say 'aa raha hu' or 'done'.").

**C. FOLLOW-UPS** (node-cron every minute, all idempotent, never send twice):
1. **Reminder**: due time passed and no reminder yet: nudge the technician, set `reminder_sent_at`.
2. **Escalation**: reminder older than GRACE and not resolved: summary with full `ticket_events` history to the admin, status `escalated`, stage `Escalated`.
3. **Voice fallback**: technician silent after reminder: outbound call to the technician; for `safety` tickets call the admin immediately.
4. **Resolution loop**: technician says done, resident is asked "theek hua?" ("haan" closes, "nahi" reopens with `reopen_count+1`, second reopen escalates).
5. **Next-day rating**: closed more than 24h (DEMO: 3 min) with no rating: ask for 1 to 5, store on ticket and Contact field.
6. **Repeat-fault detection**: tag `repeat-zone`, alert admin once per 7 days, surface in dashboard Insights.

**D. STAGE CHANGES** on the Kipps Contact at every transition (see pipeline above).

Every change writes a `ticket_events` row and syncs the Contact. If a Kipps call fails, **still save the ticket**, log the failure, and retry later. Never lose a complaint.

---

## 8. Dashboard (admin, after login)

Overview (open, late, escalated, fixed, needs-attention list), Tickets (filter, search, detail with timeline), Residents (approval state + Kipps stage/tags/fields), Technicians (workload), Insights (repeat faults, complaints by type, average resolution time, ratings). Plus a prominent **Pending approvals** badge.

## 9. Security checklist (also earns bonus points)

Parameterized SQL only, input validation on every endpoint, role and ownership checks (technician only their tickets, resident only theirs), helmet, rate limits (stricter on `/register` and `/login`), constant-time `x-api-key` compare for agent webhooks, idempotency on repeated webhooks, no stack traces or SQL in errors, no secrets in logs, CSV upload size/type limits, XSS-safe rendering. Write `docs/security-notes.md`. If you find a real flaw in the Kipps platform, report to tech@kipps.ai with reproduction steps.

---

## 10. Phases (stop after each, show proof)

**PHASE 0: Recon (no features).**
Read `docs/kipps-openapi.yaml`. Write `docs/kipps-notes.md` answering with exact endpoint, method, body or "NOT FOUND": auth header format; create/find/update contact; tags, custom fields, stage; can the voice/WhatsApp agent call my API; trigger an outbound voice call; send WhatsApp; hand off to human; webhooks. Create `scripts/recon.js` that tests auth formats on `GET /api/v1/contacts/contacts/` (print only which works, never the key), creates one labelled test contact and updates it. Report what works, what is missing, and a fallback for each gap. **Wait for my approval.**

**PHASE 1: Skeleton + DB + seed.** Express app, `/health`, schema.sql, seed.sql (MBM Boys Hostel, Chief Warden, technicians per category, 5 residents, a 20-row sample roster, one seeded admin), auth middleware, phone/rules utils, `scripts/test.sh`.

**PHASE 2: Registration + admin approval (backend then UI).** Endpoints, roster matching, guardian-number check, CSV import, approve/reject/block, Kipps Contact upsert on approval, audit log, tests for each path.

**PHASE 3: Kipps adapter + channels.** `kipps.js`, `channels/voice.js`, `channels/whatsapp.js` (feature flag `ACTIVE_CHANNEL=voice|whatsapp`), strictly from `kipps-notes.md`.

**PHASE 4: Ticket engine.** `get_context`, `create_ticket`, de-dup, assignment, due time, stage and tag sync, technician notification, failure-safe retry.

**PHASE 5: Agent setup docs** (`docs/agent-setup.md`, `docs/test-messages.md`) and then **pause while I configure the agent in the Kipps dashboard**.

**PHASE 6: Lifecycle + scheduler.** Technician updates, resident confirm, reopen, escalate, all cron jobs, `scripts/demo.sh` walking the full story in DEMO_MODE.

**PHASE 7: Hardening + automated tests** (classification, ownership, duplicate prevention, reminder-once, escalation, reopen twice, registration edge cases).

**PHASE 8: Frontend** (register page, admin console, dashboard).

**PHASE 9: Deploy + README + submission pack.** Deploy backend and DB (Render or Railway), update Kipps tool URLs, README with problem story, mermaid architecture diagram, **table mapping FixMate fields/tags/stages to Kipps Contacts**, how the voice (and WhatsApp) agent is used, setup, demo steps, limitations, `docs/demo-script.md` (5-minute video outline), LICENSE, final checklist.

### If time runs short, cut in this order
Dashboard Insights, repeat-fault tag, CSV bulk tools, voice OTP, WhatsApp adapter polish.
**Never cut:** registration + approval, Contact sync, stage changes, two follow-ups, escalation, voice call fallback, README + video.

## 11. Demo story for the 5-minute video
1. Student registers on the site, admin sees "Verified against college data", approves (Contact appears in Kipps).
2. Student calls in Hinglish: "room 214 ka fan kharab hai". Ticket created, technician assigned, ETA spoken.
3. Technician is ignored on purpose, DEMO_MODE fires reminder, then escalation with history to the Chief Warden, then voice call.
4. Technician marks done, student says "nahi hua", ticket reopens.
5. Fix, close, rating prompt.
6. Dashboard shows a repeat-fault alert for the same floor.
7. Show the Kipps Contacts view with stages, tags and fields changing live.
