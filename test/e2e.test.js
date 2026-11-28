// End-to-end: mock booking API → n8n webhook → Airtable.
// Needs: n8n running with the workflow published (npm run n8n:up && npm run n8n:setup)
// and a filled-in .env. Run: npm run test:e2e
process.env.WEBHOOK_TIMEOUT_MS ??= '120000'; // the burst test queues 20 executions

const test = require('node:test');
const assert = require('node:assert/strict');
const at = require('../src/airtable');
const { reset } = require('../scripts/reset-inventory');
const { server } = require('../src/booking-api');

let base;
const api = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return res.json();
};
const available = async (roomType) => {
  const rows = await at.listRecords('Room Stock', { filterByFormula: `{Room Type} = "${roomType}"` });
  return rows[0].fields['Available Rooms'];
};

test.before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
  await reset();
});
test.after(() => server.close());

test('confirmed booking deducts rooms and stamps Last Updated', async () => {
  const before = Date.now();
  const r = await api('POST', '/bookings', { roomType: 'Deluxe King', roomsBooked: 2, status: 'Confirmed' });
  assert.equal(r.webhook.status, 200);
  assert.equal(r.webhook.body.result, 'deducted');
  assert.equal(await available('Deluxe King'), 13);
  const [row] = await at.listRecords('Room Stock', { filterByFormula: '{Room Type} = "Deluxe King"' });
  assert.ok(Date.parse(row.fields['Last Updated']) >= before - 60_000);
});

test('unconfirmed booking leaves inventory unchanged, then deducts once confirmed', async () => {
  const r = await api('POST', '/bookings', { roomType: 'Standard Queen', roomsBooked: 3, status: 'Pending' });
  assert.equal(r.webhook.body.result, 'ignored_not_confirmed');
  assert.equal(await available('Standard Queen'), 20);

  const c = await api('PATCH', `/bookings/${r.booking.id}/status`, { status: 'Confirmed' });
  assert.equal(c.webhook.body.result, 'deducted');
  assert.equal(await available('Standard Queen'), 17);
});

test('a re-sent webhook for the same booking is not deducted twice', async () => {
  const r = await api('POST', '/bookings', { roomType: 'Standard Queen', roomsBooked: 1, status: 'Confirmed' });
  assert.equal(r.webhook.body.result, 'deducted');
  const again = await api('POST', `/bookings/${r.booking.id}/resend`);
  assert.equal(again.webhook.body.result, 'skipped_duplicate');
  assert.equal(await available('Standard Queen'), 16);
});

test('room type matching ignores case and extra spaces', async () => {
  const r = await api('POST', '/bookings', { roomType: '  deluxe   KING ', roomsBooked: 1, status: 'confirmed' });
  assert.equal(r.webhook.body.result, 'deducted');
  assert.equal(await available('Deluxe King'), 12);
});

test('unknown room type is rejected without touching inventory', async () => {
  const r = await api('POST', '/bookings', { roomType: 'Presidential Suite', roomsBooked: 1, status: 'Confirmed' });
  assert.equal(r.webhook.status, 422);
  assert.equal(r.webhook.body.result, 'rejected_unknown_room_type');
});

test('overbooking is rejected and stock never goes negative', async () => {
  const r = await api('POST', '/bookings', { roomType: 'Family Suite', roomsBooked: 6, status: 'Confirmed' });
  assert.equal(r.webhook.status, 409);
  assert.equal(r.webhook.body.result, 'rejected_insufficient_inventory');
  assert.equal(await available('Family Suite'), 5);
});

test('malformed payload is rejected with 400', async () => {
  const r = await api('POST', '/raw-webhook', { 'Booking ID': 'BK-BAD', 'Room Type': 'Deluxe King', 'Rooms Booked': -2, Status: 'Confirmed' });
  assert.equal(r.webhook.status, 400);
  assert.equal(r.webhook.body.result, 'rejected_invalid_payload');
});

test('webhook without the shared secret is refused', async () => {
  const res = await fetch(process.env.N8N_WEBHOOK_URL, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-secret': 'wrong' },
    body: JSON.stringify({ 'Booking ID': 'BK-EVIL', 'Room Type': 'Family Suite', 'Rooms Booked': 5, Status: 'Confirmed' }),
  });
  assert.equal(res.status, 403);
  assert.equal(await available('Family Suite'), 5);
});

test('20 simultaneous bookings for 5 rooms: exactly 5 succeed, stock ends at 0', { timeout: 600_000 }, async () => {
  const results = await Promise.all(Array.from({ length: 20 }, () =>
    api('POST', '/bookings', { roomType: 'Family Suite', roomsBooked: 1, status: 'Confirmed' })));
  const counts = results.reduce((m, r) => ((m[r.webhook.body.result] = (m[r.webhook.body.result] || 0) + 1), m), {});
  assert.deepEqual(counts, { deducted: 5, rejected_insufficient_inventory: 15 });
  assert.equal(await available('Family Suite'), 0);
  const logged = await at.listRecords('Processed Bookings', { filterByFormula: '{Room Type} = "Family Suite"' });
  assert.equal(logged.length, 5);
});
