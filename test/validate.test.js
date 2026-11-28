const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBooking, roomTypeKey, airtableString } = require('../src/validate');

const good = {
  'Booking ID': 'BK-1001',
  'Room Type': 'Deluxe King',
  'Rooms Booked': 2,
  Status: 'Confirmed',
  'Booking Date': '2026-12-01',
};

test('accepts a valid confirmed booking', () => {
  const r = validateBooking(good);
  assert.equal(r.valid, true);
  assert.equal(r.booking.isConfirmed, true);
  assert.equal(r.booking.roomsBooked, 2);
  assert.equal(r.booking.roomTypeKey, 'deluxe king');
});

test('accepts camelCase field names', () => {
  const r = validateBooking({ bookingId: 'BK-2', roomType: 'Suite', roomsBooked: '1', status: 'confirmed' });
  assert.equal(r.valid, true);
  assert.equal(r.booking.roomsBooked, 1);
});

test('treats any status other than Confirmed as unconfirmed', () => {
  for (const status of ['Pending', 'Cancelled', 'confirmed?', 'Unconfirmed']) {
    const r = validateBooking({ ...good, Status: status });
    assert.equal(r.valid, true);
    assert.equal(r.booking.isConfirmed, false, status);
  }
});

test('status match ignores case and spaces', () => {
  assert.equal(validateBooking({ ...good, Status: '  CONFIRMED ' }).booking.isConfirmed, true);
});

test('rejects missing fields', () => {
  const r = validateBooking({});
  assert.equal(r.valid, false);
  assert.deepEqual(r.errors.sort(), [
    'Booking ID is required',
    'Room Type is required',
    'Rooms Booked is required',
    'Status is required',
  ]);
});

test('rejects zero, negative and fractional room counts', () => {
  for (const n of [0, -1, 1.5, 'two']) {
    const r = validateBooking({ ...good, 'Rooms Booked': n });
    assert.equal(r.valid, false, String(n));
    assert.match(r.errors[0], /positive whole number/);
  }
});

test('rejects an invalid booking date', () => {
  const r = validateBooking({ ...good, 'Booking Date': 'not-a-date' });
  assert.equal(r.valid, false);
});

test('roomTypeKey normalises spacing and case', () => {
  assert.equal(roomTypeKey('  Deluxe   KING '), 'deluxe king');
});

test('airtableString escapes quotes and backslashes', () => {
  assert.equal(airtableString('a"b\\c'), '"a\\"b\\\\c"');
});
