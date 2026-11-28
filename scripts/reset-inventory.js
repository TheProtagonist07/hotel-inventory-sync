// Puts every room type back to its starting stock and clears Processed Bookings.
// Usage: npm run reset
const at = require('../src/airtable');
const { ROOMS } = require('./rooms');

async function reset() {
  const totals = new Map(ROOMS.map((r) => [r.roomType, r.total]));
  const stock = await at.listRecords('Room Stock');
  await at.updateRecords('Room Stock', stock
    .filter((r) => totals.has(r.fields['Room Type']))
    .map((r) => ({ id: r.id, fields: { 'Available Rooms': totals.get(r.fields['Room Type']), 'Last Updated': new Date().toISOString() } })));
  const processed = await at.listRecords('Processed Bookings');
  await at.deleteRecords('Processed Bookings', processed.map((r) => r.id));
  return { rooms: stock.length, cleared: processed.length };
}

if (require.main === module) {
  reset().then((r) => console.log(`✓ reset ${r.rooms} room types, cleared ${r.cleared} processed bookings`))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { reset };
