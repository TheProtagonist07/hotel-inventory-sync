# Hotel booking → Airtable room inventory sync (n8n)

When a hotel booking is **confirmed**, an n8n workflow finds the matching room type in Airtable and deducts the booked rooms from **Available Rooms**. Unconfirmed bookings change nothing.

The basic case is simple. This project is about the cases that break inventory counts in production: re-sent webhooks, two bookings in the same second, overbooking, messy room names and fake requests. Each one is covered by an end-to-end test.

```mermaid
flowchart LR
  API[Booking API<br/>mock, Node.js] -- "POST /webhook/booking<br/>X-Webhook-Secret" --> WH[n8n Webhook]
  WH --> V{Valid payload?}
  V -- no --> R400[400 rejected]
  V -- yes --> C{Status = Confirmed?}
  C -- no --> R200a[200 ignored]
  C -- yes --> D{Booking ID already<br/>processed?}
  D -- yes --> R200b[200 duplicate skipped]
  D -- no --> M{Room type found?<br/>case/space-insensitive}
  M -- no --> R422[422 unknown room type]
  M -- yes --> E{Enough rooms?}
  E -- no --> R409[409 not enough rooms]
  E -- yes --> U[Deduct Available Rooms<br/>+ set Last Updated] --> L[Log Booking ID] --> R200c[200 deducted]
```

## What can go wrong, and how it's handled

| Problem | What would happen | How the workflow prevents it |
|---|---|---|
| Booking platform re-sends a webhook (timeouts, retries) | Same booking deducted twice | Every deducted Booking ID is logged in **Processed Bookings**; repeats are skipped |
| Two bookings arrive in the same second | Both read "5", both write "4": one room lost | n8n runs one production execution at a time (`N8N_CONCURRENCY_PRODUCTION_LIMIT=1`), so read → write never overlaps |
| More rooms requested than available | Stock goes negative | Checked before writing; rejected with **409**, inventory untouched |
| `"deluxe  KING "` vs `"Deluxe King"` | No match, or the wrong row updated | Room types are trimmed, spaces collapsed and lower-cased before matching |
| Room type not in Airtable | Silent failure | Rejected with **422** so it shows up |
| Missing fields, `Rooms Booked: -2` | Garbage written to inventory | Validated first; rejected with **400** and a list of errors |
| Anyone who finds the webhook URL | Fake bookings drain inventory | Header auth: requests without the shared secret get **403** |
| Airtable rate limit (5 req/s) or a blip | Lost update | HTTP nodes retry 3× with backoff; the booking API retries on 5xx |

The workflow answers every call with a clear status and a JSON `result` (`deducted`, `ignored_not_confirmed`, `skipped_duplicate`, …), so the booking system or a monitor can act on it.

## Test results

```
npm test          # unit tests for payload validation (9 tests, no network)
npm run test:e2e  # live: booking API → n8n → Airtable
```

The end-to-end suite resets the inventory, then checks:

- a confirmed booking deducts rooms and updates **Last Updated**
- a pending booking changes nothing, then deducts once it's confirmed
- a re-sent webhook is skipped, not deducted twice
- `"  deluxe   KING "` matches **Deluxe King**
- an unknown room type → 422; overbooking → 409; a bad payload → 400; a wrong secret → 403
- **20 simultaneous bookings for the last 5 Family Suites:** exactly 5 succeed, 15 are rejected, and stock ends at exactly 0

Latest run (n8n 2.49.8 in Docker, live Airtable): **9/9 passed** in 101 s.

**Trade-off:** running one execution at a time costs throughput. Each booking takes about 3 s (four Airtable calls), so the 20-booking burst took about 67 s to drain. That's fine for a hotel's booking rate, and an exact room count matters more than speed here.

## Project layout

```
src/validate.js         payload validation (also runs inside the n8n Code node)
src/booking-api.js      mock hotel booking system: sends webhooks and retries like a real one
src/airtable.js         tiny Airtable client for setup and tests (no dependencies)
scripts/build-workflow.js  generates n8n/workflow.json from code
scripts/n8n-setup.sh    imports credentials + workflow into local n8n and publishes it
scripts/setup-airtable.js  creates the tables and seeds room stock
test/                   unit + end-to-end tests (node:test)
docker-compose.yml      n8n 2.49 with the concurrency limit
```

No npm dependencies: Node's built-in `fetch`, `http` and `node:test` only.

## Run it

Needs Node 20+, Docker, and an Airtable account.

1. **Airtable:** create an empty base named **Hotel Inventory**. Then create a [personal access token](https://airtable.com/create/tokens) with the scopes `data.records:read`, `data.records:write`, `schema.bases:read` and `schema.bases:write`, limited to that base.
2. `cp .env.example .env` and fill in `AIRTABLE_TOKEN` and `AIRTABLE_BASE_ID`.
3. `npm run setup`: creates **Room Stock** and **Processed Bookings** and seeds three room types.
4. `npm run n8n:up`, then `npm run n8n:setup`: starts n8n and imports and publishes the workflow.
5. `npm run test:e2e`

Open http://localhost:5678 to see the workflow and every execution.

## Moving to n8n Cloud

Import `n8n/workflow.json`, add the Airtable and Header Auth credentials, and replace `{{ $env.AIRTABLE_BASE_ID }}` with the base ID.

Check one thing before going live: n8n Cloud can run several executions at once. If bookings can arrive in the same second, keep the deduction step sequential so the race condition above can't happen. Either lower the instance's concurrency limit, or put an n8n queue (sub-workflow with "wait for completion") in front of the read–write step.
