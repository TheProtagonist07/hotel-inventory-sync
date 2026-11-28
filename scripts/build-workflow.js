// Generates n8n/workflow.json.
// The "Validate booking" Code node is built from src/validate.js, so the logic
// that runs in n8n is the same logic covered by test/validate.test.js.
// Usage: npm run build:workflow
const fs = require('node:fs');
const path = require('node:path');

const CRED = {
  airtable: { id: 'hotelAirtable001', name: 'Airtable (hotel demo)' },
  webhook: { id: 'hotelWebhook0001', name: 'Booking webhook secret' },
};
const WEBHOOK_ID = '6f1c3a52-7d1e-4b8a-9a0e-2f4c8b9d1e01';
const AIRTABLE = 'https://api.airtable.com/v0/{{ $env.AIRTABLE_BASE_ID }}';

const validateSrc = fs.readFileSync(path.join(__dirname, '../src/validate.js'), 'utf8')
  .replace(/module\.exports[\s\S]*$/, '');

const validateCode = `${validateSrc}
// n8n: one booking per webhook call.
const body = $input.first().json.body ?? {};
const result = validateBooking(body);
return [{ json: result.valid
  ? { valid: true, ...result.booking, formulaBookingId: airtableString(result.booking.bookingId), formulaRoomKey: airtableString(result.booking.roomTypeKey) }
  : { valid: false, errors: result.errors } }];`;

const booking = "$('Validate booking').first().json";

// ---------- node helpers ----------
let y = 0;
const pos = (col, row) => [col * 260, row * 200];

function code(name, jsCode, position) {
  return { parameters: { jsCode }, name, type: 'n8n-nodes-base.code', typeVersion: 2, position };
}

function ifNode(name, expr, position) {
  return {
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{
          id: name.toLowerCase().replace(/\W+/g, '-'),
          leftValue: `={{ ${expr} }}`,
          rightValue: '',
          operator: { type: 'boolean', operation: 'true', singleValue: true },
        }],
        combinator: 'and',
      },
      options: {},
    },
    name, type: 'n8n-nodes-base.if', typeVersion: 2.2, position,
  };
}

function airtable(name, { method = 'GET', url, query, body }, position) {
  const parameters = {
    method, url: `=${AIRTABLE}${url}`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'airtableTokenApi',
    options: {},
  };
  if (query) { parameters.sendQuery = true; parameters.queryParameters = { parameters: query }; }
  if (body) { parameters.sendBody = true; parameters.specifyBody = 'json'; parameters.jsonBody = `={{ JSON.stringify(${body}) }}`; }
  return {
    parameters, name, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position,
    credentials: { airtableTokenApi: CRED.airtable },
    // Airtable rate limit is 5 req/s per base: retry transient 429/5xx.
    retryOnFail: true, maxTries: 3, waitBetweenTries: 1500,
  };
}

function result(name, httpStatus, resultName, extra, position) {
  return code(name, `return [{ json: { httpStatus: ${httpStatus}, result: '${resultName}', bookingId: ${booking}.bookingId ?? null${extra ? ', ' + extra : ''} } }];`, position);
}

// ---------- nodes ----------
const nodes = [
  {
    parameters: {
      httpMethod: 'POST', path: 'booking', authentication: 'headerAuth',
      responseMode: 'responseNode', options: {},
    },
    name: 'Booking webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2.1, position: pos(0, 2),
    webhookId: WEBHOOK_ID, credentials: { httpHeaderAuth: CRED.webhook },
  },
  code('Validate booking', validateCode, pos(1, 2)),
  ifNode('Valid payload?', '$json.valid', pos(2, 2)),
  code('Reject: invalid payload', "return [{ json: { httpStatus: 400, result: 'rejected_invalid_payload', errors: $json.errors } }];", pos(3, 4)),
  ifNode('Status is Confirmed?', '$json.isConfirmed', pos(3, 1)),
  result('Ignore: not confirmed', 200, 'ignored_not_confirmed', `status: ${booking}.status`, pos(4, 3)),
  airtable('Find processed booking', {
    url: '/Processed%20Bookings',
    query: [
      { name: 'filterByFormula', value: `={{ '{Booking ID} = ' + ${booking}.formulaBookingId }}` },
      { name: 'maxRecords', value: '1' },
    ],
  }, pos(4, 0)),
  ifNode('Already processed?', '$json.records.length > 0', pos(5, 0)),
  result('Skip: duplicate webhook', 200, 'skipped_duplicate', '', pos(6, -1)),
  airtable('Find room type', {
    url: '/Room%20Stock',
    query: [
      { name: 'filterByFormula', value: `={{ 'LOWER(TRIM({Room Type})) = ' + ${booking}.formulaRoomKey }}` },
      { name: 'maxRecords', value: '1' },
    ],
  }, pos(6, 1)),
  ifNode('Room type found?', '$json.records.length === 1', pos(7, 1)),
  result('Reject: unknown room type', 422, 'rejected_unknown_room_type', `roomType: ${booking}.roomType`, pos(8, 3)),
  ifNode('Enough rooms?', `Number($json.records[0].fields['Available Rooms'] ?? 0) >= ${booking}.roomsBooked`, pos(8, 0)),
  result('Reject: not enough rooms', 409, 'rejected_insufficient_inventory',
    `available: Number($('Find room type').first().json.records[0].fields['Available Rooms'] ?? 0), requested: ${booking}.roomsBooked`, pos(9, 2)),
  airtable('Deduct rooms', {
    method: 'PATCH',
    url: "/Room%20Stock/{{ $('Find room type').first().json.records[0].id }}",
    body: `{ fields: { 'Available Rooms': Number($('Find room type').first().json.records[0].fields['Available Rooms'] ?? 0) - ${booking}.roomsBooked, 'Last Updated': $now.toISO() } }`,
  }, pos(9, -1)),
  airtable('Log processed booking', {
    method: 'POST',
    url: '/Processed%20Bookings',
    body: `{ fields: { 'Booking ID': ${booking}.bookingId, 'Room Type': $('Find room type').first().json.records[0].fields['Room Type'], 'Rooms Booked': ${booking}.roomsBooked, 'Booking Date': ${booking}.bookingDate ?? '', 'Processed At': $now.toISO() } }`,
  }, pos(10, -1)),
  result('Done: rooms deducted', 200, 'deducted',
    `roomType: $('Deduct rooms').first().json.fields['Room Type'], availableRooms: $('Deduct rooms').first().json.fields['Available Rooms']`, pos(11, -1)),
  {
    parameters: {
      respondWith: 'json',
      responseBody: '={{ JSON.stringify($json) }}',
      options: { responseCode: '={{ $json.httpStatus }}' },
    },
    name: 'Respond', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, position: pos(12, 2),
  },
];

// ---------- wiring ----------
const connections = {};
const link = (from, to, output = 0) => {
  connections[from] ??= { main: [] };
  while (connections[from].main.length <= output) connections[from].main.push([]);
  connections[from].main[output].push({ node: to, type: 'main', index: 0 });
};
link('Booking webhook', 'Validate booking');
link('Validate booking', 'Valid payload?');
link('Valid payload?', 'Status is Confirmed?', 0);
link('Valid payload?', 'Reject: invalid payload', 1);
link('Status is Confirmed?', 'Find processed booking', 0);
link('Status is Confirmed?', 'Ignore: not confirmed', 1);
link('Find processed booking', 'Already processed?');
link('Already processed?', 'Skip: duplicate webhook', 0);
link('Already processed?', 'Find room type', 1);
link('Find room type', 'Room type found?');
link('Room type found?', 'Enough rooms?', 0);
link('Room type found?', 'Reject: unknown room type', 1);
link('Enough rooms?', 'Deduct rooms', 0);
link('Enough rooms?', 'Reject: not enough rooms', 1);
link('Deduct rooms', 'Log processed booking');
link('Log processed booking', 'Done: rooms deducted');
for (const n of ['Reject: invalid payload', 'Ignore: not confirmed', 'Skip: duplicate webhook',
  'Reject: unknown room type', 'Reject: not enough rooms', 'Done: rooms deducted']) link(n, 'Respond');

const workflow = {
  id: 'hotelInventory01',
  name: 'Hotel booking → Airtable room inventory sync',
  nodes, connections,
  settings: { executionOrder: 'v1' },
  active: false,
};

const out = path.join(__dirname, '../n8n/workflow.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(workflow, null, 2) + '\n');
console.log(`✓ wrote ${path.relative(process.cwd(), out)} (${nodes.length} nodes)`);
module.exports = { CRED };
