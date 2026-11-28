#!/bin/sh
# Imports the two credentials and the workflow into the local n8n container, then publishes it.
# Reads secrets from .env; nothing is printed. The temporary credential file is deleted.
set -eu
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Create .env from .env.example first"; exit 1; }
set -a; . ./.env; set +a
[ -n "${AIRTABLE_TOKEN:-}" ] && [ -n "${AIRTABLE_BASE_ID:-}" ] || { echo "AIRTABLE_TOKEN and AIRTABLE_BASE_ID must be set in .env"; exit 1; }

if [ -z "${WEBHOOK_SECRET:-}" ]; then
  WEBHOOK_SECRET=$(openssl rand -hex 24)
  if grep -q '^WEBHOOK_SECRET=' .env; then
    sed -i '' "s/^WEBHOOK_SECRET=.*/WEBHOOK_SECRET=$WEBHOOK_SECRET/" .env
  else
    echo "WEBHOOK_SECRET=$WEBHOOK_SECRET" >> .env
  fi
  echo "✓ generated WEBHOOK_SECRET in .env"
fi

node scripts/build-workflow.js

mkdir -p .n8n-import && chmod 700 .n8n-import
trap 'rm -rf .n8n-import' EXIT
node -e '
const fs = require("fs");
fs.writeFileSync(".n8n-import/credentials.json", JSON.stringify([
  { id: "hotelAirtable001", name: "Airtable (hotel demo)", type: "airtableTokenApi",
    data: { accessToken: process.env.AIRTABLE_TOKEN } },
  { id: "hotelWebhook0001", name: "Booking webhook secret", type: "httpHeaderAuth",
    data: { name: "X-Webhook-Secret", value: process.env.WEBHOOK_SECRET } },
]), { mode: 0o600 });'

C=$(docker compose ps -q n8n)
[ -n "$C" ] || { echo "n8n is not running: npm run n8n:up"; exit 1; }
docker cp .n8n-import/credentials.json "$C":/tmp/credentials.json
docker compose exec -T -u root n8n chown node /tmp/credentials.json
status=0
docker compose exec -T n8n n8n import:credentials --input=/tmp/credentials.json >/dev/null || status=$?
docker compose exec -T -u root n8n rm -f /tmp/credentials.json
[ "$status" -eq 0 ] || { echo "credential import failed"; exit "$status"; }
echo "✓ credentials imported"
docker compose exec -T n8n n8n import:workflow --input=/workflows/workflow.json >/dev/null
echo "✓ workflow imported"
docker compose exec -T n8n n8n publish:workflow --id=hotelInventory01 >/dev/null
docker compose restart n8n >/dev/null
echo "✓ workflow published; n8n restarted → http://localhost:5678"
