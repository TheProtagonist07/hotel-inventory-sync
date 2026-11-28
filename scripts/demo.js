// Demo run for screen recordings: resets stock, then sends a readable sequence of
// bookings through the mock booking API → n8n → Airtable and prints each result.
// Usage: npm run demo
process.env.WEBHOOK_TIMEOUT_MS ??= '120000';
const at = require('../src/airtable');
const { reset } = require('./reset-inventory');
const { server } = require('../src/booking-api');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stock = async () => Object.fromEntries((await at.listRecords('Room Stock'))
  .map((r) => [r.fields['Room Type'], r.fields['Available Rooms']]));

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const api = async (method, path, body) => (await fetch(base + path, {
    method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  })).json();
  const show = (label, r) => console.log(`${label.padEnd(44)} → ${r.webhook.status} ${r.webhook.body.result}`);

  await reset();
  console.log('Stock before:', await stock(), '\n');
  const delay = Number(process.env.DEMO_PAUSE_MS || 2500);

  show('Confirmed: 2 × Deluxe King', await api('POST', '/bookings', { roomType: 'Deluxe King', roomsBooked: 2, status: 'Confirmed' }));
  await wait(delay);
  const p = await api('POST', '/bookings', { roomType: 'Standard Queen', roomsBooked: 3, status: 'Pending' });
  show('Pending: 3 × Standard Queen', p);
  await wait(delay);
  show('…same booking now Confirmed', await api('PATCH', `/bookings/${p.booking.id}/status`, { status: 'Confirmed' }));
  await wait(delay);
  show('Same webhook re-sent (duplicate)', await api('POST', `/bookings/${p.booking.id}/resend`));
  await wait(delay);
  show('Unknown room: Presidential Suite', await api('POST', '/bookings', { roomType: 'Presidential Suite', roomsBooked: 1, status: 'Confirmed' }));
  await wait(delay);

  console.log('\n20 simultaneous bookings for the last 5 Family Suites…');
  const burst = await Promise.all(Array.from({ length: 20 }, () =>
    api('POST', '/bookings', { roomType: 'Family Suite', roomsBooked: 1, status: 'Confirmed' })));
  const counts = burst.reduce((m, r) => ((m[r.webhook.body.result] = (m[r.webhook.body.result] || 0) + 1), m), {});
  console.log('Burst results:', counts, '\n');
  console.log('Stock after:', await stock());
  server.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
