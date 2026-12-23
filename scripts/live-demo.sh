#!/usr/bin/env bash
# FixMate Live Demo (hits a RUNNING server via curl so real Kipps Contact changes appear live)
#
# Usage:
#   BASE_URL=http://localhost:3000 \
#   AGENT_API_KEY=your_agent_api_key \
#   ADMIN_EMAIL=warden@mbmhostel.edu.in \
#   ADMIN_PASSWORD=ChangeMe@123 \
#   bash scripts/live-demo.sh
#
# Requires: curl, node (used only for safe JSON field extraction — no jq required).

set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
AGENT_API_KEY="${AGENT_API_KEY:-}"
ADMIN_EMAIL="${ADMIN_EMAIL:-warden@mbmhostel.edu.in}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-ChangeMe@123}"
RESIDENT_PHONE="${RESIDENT_PHONE:-+919829200091}"
RESIDENT_ID_CODE="${RESIDENT_ID_CODE:-MBM2024CS003}"
TECH_PHONE="${TECH_PHONE:-+919829100001}"
COOKIE_JAR="$(mktemp)"
trap 'rm -f "$COOKIE_JAR"' EXIT

if [[ -z "$AGENT_API_KEY" ]]; then
  echo "ERROR: Set AGENT_API_KEY env var matching your running server."
  exit 1
fi

json_get() {
  node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); const v = process.argv[1].split('.').reduce((a,k)=>a?.[k], d); console.log(v ?? '');" "$1"
}

echo "==============================================================="
echo "  FixMate LIVE curl Demo against $BASE_URL"
echo "==============================================================="

echo -e "\n0) Health check"
curl -sS "$BASE_URL/health"; echo ""

echo -e "\n1) Register student ($RESIDENT_ID_CODE / $RESIDENT_PHONE)"
REG_RESP=$(curl -sS -X POST "$BASE_URL/api/register" \
  -H "Content-Type: application/json" \
  -d "{\"property_id\":1,\"identifier\":\"$RESIDENT_ID_CODE\",\"phone\":\"$RESIDENT_PHONE\"}")
echo "$REG_RESP"
RESIDENT_DB_ID=$(echo "$REG_RESP" | json_get "id")

echo -e "\n2) Login as Chief Warden"
curl -sS -c "$COOKIE_JAR" -X POST "$BASE_URL/api/auth/login" \
  -H "Content-Type: application/json" \
  -d "{\"identifier\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}"; echo ""

if [[ -n "$RESIDENT_DB_ID" ]]; then
  echo -e "\n3) Approve resident #$RESIDENT_DB_ID (SAVE -> upserts Kipps Contact stage=Registered)"
  curl -sS -b "$COOKIE_JAR" -X POST "$BASE_URL/api/admin/residents/$RESIDENT_DB_ID/approve" \
    -H "Content-Type: application/json" \
    -d '{"send_confirmation":true}'; echo ""
fi

echo -e "\n4) Agent get_context"
curl -sS -X POST "$BASE_URL/api/agent/get_context" \
  -H "Content-Type: application/json" \
  -H "x-api-key: $AGENT_API_KEY" \
  -d "{\"phone\":\"$RESIDENT_PHONE\"}"; echo ""

echo -e "\n5) Agent create_ticket (Hinglish: 'room 216 ka fan kharab hai' + availability)"
TICKET_RESP=$(curl -sS -X POST "$BASE_URL/api/agent/create_ticket" \
  -H "Content-Type: application/json" \
  -H "x-api-key: $AGENT_API_KEY" \
  -d "{\"phone\":\"$RESIDENT_PHONE\",\"description\":\"room 216 ka fan kharab hai\",\"availability\":\"aaj shaam 5 se 7 baje\"}");
echo "$TICKET_RESP"
TICKET_ID=$(echo "$TICKET_RESP" | json_get "ticket.id")

echo -e "\n6) Run scheduler tick (checks pre-slot / scheduled reminders / escalations / repeat faults)"
curl -sS -b "$COOKIE_JAR" -X POST "$BASE_URL/api/admin/scheduler/run" \
  -H "Content-Type: application/json" -d '{}'; echo ""

if [[ -n "$TICKET_ID" ]]; then
  TOMORROW_IST=$(node -e "const d = new Date(Date.now() + 24*60*60*1000); console.log(d.toISOString());")
  echo -e "\n6b) Technician schedules Ticket #$TICKET_ID for $TOMORROW_IST (stage -> Scheduled + resident notified)"
  curl -sS -X POST "$BASE_URL/api/agent/update_ticket" \
    -H "Content-Type: application/json" \
    -H "x-api-key: $AGENT_API_KEY" \
    -d "{\"phone\":\"$TECH_PHONE\",\"ticket_id\":$TICKET_ID,\"status\":\"scheduled\",\"scheduled_for\":\"$TOMORROW_IST\",\"note\":\"Bringing capacitor\"}"; echo ""

  echo -e "\n6c) Resident updates availability via set_availability (clears slot & re-notifies technician)"
  curl -sS -X POST "$BASE_URL/api/agent/set_availability" \
    -H "Content-Type: application/json" \
    -H "x-api-key: $AGENT_API_KEY" \
    -d "{\"phone\":\"$RESIDENT_PHONE\",\"ticket_id\":$TICKET_ID,\"availability\":\"kal shaam 6 se 8 baje\",\"not_available_reason\":\"Class during earlier slot\"}"; echo ""

  echo -e "\n6d) Technician re-schedules Ticket #$TICKET_ID for $TOMORROW_IST"
  curl -sS -X POST "$BASE_URL/api/agent/update_ticket" \
    -H "Content-Type: application/json" \
    -H "x-api-key: $AGENT_API_KEY" \
    -d "{\"phone\":\"$TECH_PHONE\",\"ticket_id\":$TICKET_ID,\"status\":\"scheduled\",\"scheduled_for\":\"$TOMORROW_IST\",\"note\":\"Confirmed evening slot\"}"; echo ""

  echo -e "\n7) Technician marks Ticket #$TICKET_ID resolved"
  curl -sS -X POST "$BASE_URL/api/agent/update_ticket" \
    -H "Content-Type: application/json" \
    -H "x-api-key: $AGENT_API_KEY" \
    -d "{\"phone\":\"$TECH_PHONE\",\"ticket_id\":$TICKET_ID,\"status\":\"resolved\",\"note\":\"Checked fan\"}"; echo ""

  echo -e "\n8) Resident says 'nahi hua' (Reopen #1)"
  curl -sS -X POST "$BASE_URL/api/agent/confirm_ticket" \
    -H "Content-Type: application/json" \
    -H "x-api-key: $AGENT_API_KEY" \
    -d "{\"phone\":\"$RESIDENT_PHONE\",\"ticket_id\":$TICKET_ID,\"confirmed\":false,\"note\":\"Still making noise\"}"; echo ""

  echo -e "\n9) Resident says 'nahi hua' again (Reopen #2 -> auto ESCALATED!)"
  curl -sS -X POST "$BASE_URL/api/agent/confirm_ticket" \
    -H "Content-Type: application/json" \
    -H "x-api-key: $AGENT_API_KEY" \
    -d "{\"phone\":\"$RESIDENT_PHONE\",\"ticket_id\":$TICKET_ID,\"confirmed\":false,\"note\":\"Stopped again\"}"; echo ""

  echo -e "\n10) Resident confirms 'haan' and gives rating 5/5 (Closed)"
  curl -sS -X POST "$BASE_URL/api/agent/confirm_ticket" \
    -H "Content-Type: application/json" \
    -H "x-api-key: $AGENT_API_KEY" \
    -d "{\"phone\":\"$RESIDENT_PHONE\",\"ticket_id\":$TICKET_ID,\"confirmed\":true,\"rating\":5}"; echo ""
fi

echo -e "\n==============================================================="
echo "  LIVE DEMO COMPLETE — Check /admin and Kipps Contacts!"
echo "==============================================================="
