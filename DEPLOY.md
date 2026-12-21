# Deploy FixMate

## Option 1: Railway (Recommended — Backend + MySQL)

### 1. Create Project & Provision MySQL
1. Sign in to [Railway](https://railway.app) → **New Project** → **Deploy from GitHub repo** (select your public `fixmate-kipps` repository).
2. In the same project canvas, click **+ New** → **Database** → **Add MySQL**.
3. Railway automatically provisions `MYSQLHOST`, `MYSQLPORT`, `MYSQLDATABASE`, `MYSQLUSER`, and `MYSQLPASSWORD`.

### 2. Configure Backend Environment Variables
Open your Node.js service → **Variables** tab and add:

```env
NODE_ENV=production
PORT=3000
PUBLIC_URL=https://<your-railway-domain>.up.railway.app

# Use Railway MySQL reference variables:
DB_HOST=${{MySQL.MYSQLHOST}}
DB_PORT=${{MySQL.MYSQLPORT}}
DB_NAME=${{MySQL.MYSQLDATABASE}}
DB_USER=${{MySQL.MYSQLUSER}}
DB_PASSWORD=${{MySQL.MYSQLPASSWORD}}

# Demo & calling flags
DEMO_MODE=true
MOCK_CALLS=true
ACTIVE_CHANNEL=voice

# Security (generate strong random strings!)
SESSION_SECRET=<random-32+-chars>
AGENT_API_KEY=<random-32+-chars>
GUARDIAN_HASH_SALT=<random-32+-chars>

# Kipps.AI (put your real key ONLY in Railway Variables, never in git)
KIPPS_BASE_URL=https://backend.kipps.ai
KIPPS_API_KEY=<your-real-kipps-api-key>
# Set to whatever `node scripts/recon.js` reported: none | Bearer | Api-Key | Token
KIPPS_AUTH_PREFIX=none
KIPPS_ORG_ID=
KIPPS_VOICEBOT_ID=
KIPPS_OUTBOUND_CAMPAIGN_UUID=
KIPPS_WHATSAPP_AGENT_UUID=
KIPPS_WHATSAPP_NUMBER=

# Seeded Chief Warden login (change password immediately!)
SEED_ADMIN_EMAIL=warden@mbmhostel.edu.in
SEED_ADMIN_PHONE=+919829000001
SEED_ADMIN_PASSWORD=<strong-password>
```

### 3. Generate Public Domain & Verify Build
1. Service → **Settings** → **Networking** → **Generate Domain**.
2. Copy the generated URL (e.g., `https://fixmate-production.up.railway.app`) and update `PUBLIC_URL`.
3. Railway runs `npm install` and `npm start` automatically.

### 4. Initialize MySQL Schema & Seed Data
Run once using the Railway CLI (or service Shell):
```bash
railway login
railway link
railway run npm run db:setup
```
Verify:
- `GET https://<your-railway-domain>/health` → returns `{ "ok": true, "db": "connected", ... }`.
- Open `https://<your-railway-domain>/register` and `https://<your-railway-domain>/admin`.

### 5. Point Kipps Voicebot to Your Deployed URL
In the Kipps Dashboard, update all 6 HTTP tool URLs (from [docs/agent-setup.md](file:///d:/fixmate%20project/docs/agent-setup.md)) to:
- `https://<your-railway-domain>/api/agent/get_context`
- `https://<your-railway-domain>/api/agent/create_ticket`
- `https://<your-railway-domain>/api/agent/get_ticket_status`
- `https://<your-railway-domain>/api/agent/update_ticket`
- `https://<your-railway-domain>/api/agent/confirm_ticket`
- `https://<your-railway-domain>/api/agent/escalate_ticket`

With header:
```text
x-api-key: <same value as AGENT_API_KEY in Railway>
```

If using the post-call webhook fallback, set `Voicebot.webhook_url` to:
```text
https://<your-railway-domain>/api/agent/post_call_webhook
```

*(When you want real outbound calls after verifying credits & campaign workflow webhook, flip `MOCK_CALLS=false`.)*

---

## Option 2: Render
A ready-to-use Blueprint is included at [render.yaml](file:///d:/fixmate%20project/render.yaml). Note that Render does not offer a managed MySQL free tier, so attach an external MySQL 8+ database (e.g., Railway MySQL, PlanetScale, or Aiven) via `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`, then run `npm run db:setup`.
