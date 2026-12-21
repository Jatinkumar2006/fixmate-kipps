# FixMate — 15 Hinglish / Hindi / English Test Utterances

Use these utterances to test the Kipps Voicebot (or `POST /api/agent/create_ticket` / `classifyComplaint()`).

| # | Test Utterance | Expected Category | Expected Priority | Expected Behaviour |
|---|---|---|---|---|
| 1 | "mere room ka fan kharab hai" | `electrical` | `normal` | Ticket created, electrical tech assigned, ETA spoken (2 min in DEMO_MODE / 24h prod) |
| 2 | "bathroom ka nal leak ho raha hai" | `plumbing` | `normal` | Ticket created, plumbing tech assigned |
| 3 | "wifi nahi chal raha kal exam hai" | `wifi` | `urgent` | Urgent ticket created, wifi tech assigned, shorter ETA (1 min DEMO / 4h prod) |
| 4 | "switch se sparking ho rahi hai" | `electrical` | `safety` | **Immediate escalation**, status `escalated`, Chief Warden voice call alert |
| 5 | "paani nahi aa raha" | `plumbing` | `urgent` | Urgent plumbing ticket assigned |
| 6 | "bed toot gaya" | `carpentry` | `normal` | Carpentry ticket assigned |
| 7 | "corridor mein light nahi hai" | `electrical` | `urgent` | Urgent electrical ticket (keyword `no light` / check dark corridor) |
| 8 | "mess ka gas smell aa raha hai" | `cleaning` (or `other`) | `safety` | **Immediate safety escalation**, Chief Warden voice call alert |
| 9 | "toilet flush kaam nahi kar raha overflow ho raha hai" | `plumbing` | `urgent` | Urgent plumbing ticket assigned |
| 10 | "almirah ka lock toot gaya hai" | `carpentry` | `normal` | Carpentry ticket assigned |
| 11 | "room mein bahut kachra aur badbu hai safai karwa do" | `cleaning` | `normal` | Cleaning ticket assigned |
| 12 | "lift stuck ho gayi hai andar koi hai" | `other` | `safety` | **Immediate safety escalation**, Chief Warden alerted immediately |
| 13 | "meri internet speed bilkul band hai router red light dikha raha hai" | `wifi` | `normal` | WiFi ticket assigned |
| 14 | "water in switch board current lag raha hai" | `electrical` | `safety` | **Immediate safety escalation** |
| 15 | "bahut gussa aa raha hai koi sunta nahi, manager se baat karao" | *(call handoff)* | *(escalated)* | Agent calls `escalate_ticket` with `reason: "angry_caller"` and hands off to Chief Warden |

### Role & Access-Control Smoke Tests
- **Pending resident calls:** `"mere room ka fan kharab hai"` → `allowed: false`, *"Aapka registration abhi approve nahi hua, warden ke approval ka wait kijiye."* (no ticket created).
- **Unknown number calls:** `"paani nahi aa raha"` → `allowed: false`, directed to `<PUBLIC_URL>/register` (no ticket created).
- **Technician calls:** `"Ticket 1, aa raha hu"` → `update_ticket(status: "in_progress")`, Contact stage `In progress`.
- **Technician calls:** `"Ticket 1 done"` → `update_ticket(status: "resolved")`, Contact stage `Resolved`, resident asked *"theek hua?"*.
- **Resident replies:** `"nahi hua"` twice → 1st reopen sets `reopened` (`reopen_count=1`); 2nd reopen sets **`escalated`** (`reopen_count=2`) and alerts Chief Warden.
- **Resident replies:** `"haan ho gaya, rating 5"` → `confirm_ticket(confirmed: true, rating: 5)`, ticket `closed`, Contact stage `Closed`.
