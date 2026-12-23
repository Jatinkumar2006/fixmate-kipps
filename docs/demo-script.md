# FixMate — 5-Minute Video Demo Script

Target duration: **4:30 – 4:45 minutes** (max allowed by Kipps hackathon: 5 min).
Live deployment:
- Resident Registration: `https://fixmate-kipps-production.up.railway.app/register`
- Chief Warden Desk: `https://fixmate-kipps-production.up.railway.app/admin`
- GitHub Repo: `https://github.com/Jatinkumar2006/fixmate-kipps`

Recommended setup before recording:
- `DEMO_MODE=true`, `MOCK_CALLS=true`, `OUTBOUND_ENABLED=false`, `PUBLIC_VOICE_NUMBER=08065390623`.
- Open 4 browser tabs: `/register`, `/admin` (logged in as **Chief Warden**), **Kipps Contacts**, and **Kipps Voicebot (`FixMate`)**.
- Optional clean start: on `/admin` → **Call and audit logs** → **Reset demo tickets** → type `RESET`.

---

### 0:00 – 0:45 | Problem & Solution Hook
- Show `/register` (including the saffron **FixMate AI voicebot number** box).
- Introduce the hostel maintenance problem (word-of-mouth, forgotten complaints, no deadlines, repeat faults) and how FixMate solves it with **Kipps Voicebot** and **Kipps Contacts**.

### 0:45 – 1:25 | Registration & Chief Warden Approval (SAVE Automation)
- Enter a roll number → click **Verify ID** (shows **masked name only** for privacy — never exposes email/phone/room to unauthenticated visitors).
- Submit with student's own mobile (guardian numbers are blocked via salted SHA-256 hashes).
- On `/admin` → **Pending approvals** → show **Matched official list** → click **Approve**.
- Refresh **Kipps Contacts**: Contact created with `stage = Registered`, tags `approved-resident` + `stage:registered`.

### 1:25 – 2:15 | Hinglish Voice Complaint & Scheduling (DECIDE & ACT)
- Call the Kipps Voicebot (`08065390623`) or run a voice test in Hinglish: *"Mere room ka fan kharab hai. Aaj shaam 5 se 7 baje room mein milunga."*
- Show `get_context` access control, automatic classification, duplicate check, least-loaded technician assignment, stored `availability`, **no fake ETA**, and live Kipps Contact update to `Assigned` (`stage:assigned`).
- Explain technician scheduling (`update_ticket(status="scheduled", scheduled_for=...)`, `cannot_attend` reassignment) and resident `set_availability`.

### 2:15 – 3:15 | Automated Follow-Ups, Escalation & Audit-Ready Logs
- Point to the **Real phone calls** status banner (safety guards: `MOCK_CALLS`, `OUTBOUND_ENABLED`, allowlist, calling hours 8 AM–9 PM IST with safety bypass, daily cap, max 3 attempts / 10-min spacing).
- Click **Run follow-up** → plain-English summary notice (never raw JSON).
- Open ticket **Activity** modal (`Call technician now` / `Call resident now`, merged events + calls, complaint summary sentence, collapsed **Technical details**).
- Show **Call and audit logs** tab: plain-English purpose/result labels (`Simulated (demo mode)`), last-4 phone masking toggle, readable audit sentences, formula-safe CSV export.

### 3:15 – 4:15 | Repeat Faults, Dual Channel Honesty & Architecture
- Show **Repeated problems (last 30 days)** panel (`repeat-zone` tag) and `README.md` Mermaid architecture diagram + Kipps Contacts mapping table.
- Note honestly: **Voicebot is primary** while **WhatsApp sits ready** behind the shared adapter (`ACTIVE_CHANNEL=whatsapp`) pending Meta display-name approval (error `131037`).

### 4:15 – 4:40 | Tests, Security & Close
- Show `npm test` (**61/61 passing**) and `docs/security-notes.md` (strict CSP, zero inline JS, parameterized SQL, constant-time `x-api-key`, zero secrets in repo).
- Close: *"FixMate — zero lost complaints, full accountability, built with Kipps.AI."*
