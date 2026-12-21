# FixMate — 5-Minute Video Demo Script

Target duration: **4:30 – 5:00 minutes** (max allowed by Kipps hackathon: 5 min).
Recommended setup before recording:
- `DEMO_MODE=true`, `MOCK_CALLS=true` (or `false` if live outbound credits are active).
- Open 3 browser tabs: `/register`, `/admin` (logged in as **Chief Warden**), and **Kipps Contacts** dashboard.

---

### 0:00 – 0:35 | Problem Hook
- Show a quick title slide or `/register`.
- Voiceover: *"In Indian hostels, when a fan stops working in Room 214, a student tells the guard, who tells a technician, who comes whenever. No ticket, no deadline, no escalation, and repeated floor faults go unnoticed. FixMate fixes that with Kipps Voicebot and Kipps Contacts."*

### 0:35 – 1:25 | Resident Registration & Chief Warden Approval (SAVE Automation)
- Open `/register`, pick **MBM Boys Hostel, Jodhpur**.
- Enter roll number `MBM2024CS003` → click **Verify ID** → auto-fills Kartik Joshi, Block A, Room 216.
- Mention briefly: *"If someone enters a parent's number, FixMate blocks it using hashed guardian numbers — raw guardian numbers are never stored."*
- Enter student's own mobile → submit.
- Switch to `/admin` → show **Pending approvals badge** + green **"Verified against college data"** badge → click **Approve**.
- Switch to **Kipps Contacts** → show the new Contact created with `stage = Registered`, tags `approved-resident` + `stage:registered`, and custom fields (`room`, `block`, `zone`, `identifier`).

### 1:25 – 2:10 | Hinglish Voice Complaint & Ticket Creation (AI ACTION)
- Place a call to the Kipps Voicebot (or run the `create_ticket` step in `scripts/live-demo.sh`) and say: *"room 214 ka fan kharab hai"*.
- Point out:
  - `get_context` ran first (access control).
  - Ticket created (`electrical`, `normal`), least-loaded technician assigned, ETA read back (2 min in `DEMO_MODE`).
  - Refresh Kipps Contacts: `stage` changed to `Assigned`, tags `electrical`, `normal`, `stage:assigned` added.

### 2:10 – 3:05 | Automated Follow-Ups: Reminder, Escalation, Voice Fallback
- Technician ignores the ticket on purpose.
- Click **Run Follow-up Tick** (or let `node-cron` tick in `DEMO_MODE`):
  - At +2m: overdue reminder logged in `call_logs` and `ticket_events`.
  - At +4m: escalation fires with **full `ticket_events` history** to the Chief Warden + voice fallback call to technician.
- Open the ticket **Timeline Modal** in `/admin` and scroll through every event.
- Show Kipps Contact moved to `stage = Escalated` (`stage:escalated`).

### 3:05 – 3:55 | Resolution Loop: Reopen Twice → Auto-Escalate → Close & Rating
- Technician marks resolved (`update_ticket`).
- Resident says *"nahi hua"* → Reopen #1 (`stage = Reopened`).
- Resident says *"nahi hua"* again → Reopen #2 **auto-escalates** with full history + Chief Warden call!
- Technician fixes → Resident says *"haan"* → `stage = Closed`.
- Show next-day rating prompt (`DEMO_MODE`: 3m) → resident rates `5/5` (`last_rating = 5` synced to Contact).

### 3:55 – 4:30 | Repeat-Fault Alert & Safety Escalation
- Show the **Repeat-Fault Zones** card in `/admin` (*"Repeat fault: 3 electrical tickets in Block A - Floor 2 within 30 days"*) and `repeat-zone` tag in Kipps.
- Highlight the **architecture**: MySQL stores full ticket history, Kipps Contacts holds live stage/tags/fields, voice is primary while WhatsApp sits ready behind a channel adapter.

### 4:30 – 4:50 | Wrap-Up & Close
- Show `npm test` passing (`29/29`), `docs/security-notes.md`, and public GitHub repo URL.
- One-line close: *"FixMate — zero lost complaints, full accountability, built with Kipps.AI."*
