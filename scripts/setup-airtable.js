// Creates the two tables in your "Hotel Inventory" base (if missing) and seeds room stock.
// Usage: npm run setup
const at = require('../src/airtable');
const { ROOMS } = require('./rooms');

const TABLES = [
  {
    name: 'Room Stock',
    description: 'Live room inventory. n8n deducts confirmed bookings here.',
    fields: [
      { name: 'Room Type', type: 'singleLineText' },
      { name: 'Total Rooms', type: 'number', options: { precision: 0 } },
      { name: 'Available Rooms', type: 'number', options: { precision: 0 } },
      { name: 'Last Updated', type: 'dateTime', options: { dateFormat: { name: 'iso' }, timeFormat: { name: '24hour' }, timeZone: 'utc' } },
    ],
  },
  {
    name: 'Processed Bookings',
    description: 'One row per booking already deducted. Stops a re-sent webhook from deducting twice.',
    fields: [
      { name: 'Booking ID', type: 'singleLineText' },
      { name: 'Room Type', type: 'singleLineText' },
      { name: 'Rooms Booked', type: 'number', options: { precision: 0 } },
      { name: 'Booking Date', type: 'singleLineText' },
      { name: 'Processed At', type: 'dateTime', options: { dateFormat: { name: 'iso' }, timeFormat: { name: '24hour' }, timeZone: 'utc' } },
    ],
  },
];

(async () => {
  const existing = new Set((await at.getTables()).map((t) => t.name));
  for (const def of TABLES) {
    if (existing.has(def.name)) console.log(`✓ table "${def.name}" already exists`);
    else { await at.createTable(def); console.log(`+ created table "${def.name}"`); }
  }

  const stock = await at.listRecords('Room Stock');
  const have = new Set(stock.map((r) => r.fields['Room Type']));
  const missing = ROOMS.filter((r) => !have.has(r.roomType));
  if (missing.length) {
    await at.createRecords('Room Stock', missing.map((r) => ({
      'Room Type': r.roomType, 'Total Rooms': r.total, 'Available Rooms': r.total, 'Last Updated': new Date().toISOString(),
    })));
    console.log(`+ seeded ${missing.length} room types`);
  } else console.log('✓ room types already seeded');
})().catch((e) => { console.error(e.message); process.exit(1); });
