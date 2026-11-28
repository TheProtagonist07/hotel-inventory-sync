// Booking payload validation and normalisation.
//
// This file is the single source of truth for the "Validate booking" Code node:
// scripts/build-workflow.js copies the body of validateBooking() into the n8n
// workflow, so the same logic is unit-tested here and runs inside n8n.

/**
 * Turn a room type into a stable match key: trims, collapses inner spaces,
 * lower-cases. "  Deluxe   King " and "deluxe king" both become "deluxe king".
 */
function roomTypeKey(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Validate one booking webhook body.
 * Accepts the field names from the client brief in either "Title Case" or camelCase.
 * Returns { valid: true, booking } or { valid: false, errors: [...] }.
 */
function validateBooking(body) {
  const pick = (...keys) => {
    for (const k of keys) if (body && body[k] !== undefined && body[k] !== null) return body[k];
    return undefined;
  };

  const errors = [];
  const bookingId = String(pick('Booking ID', 'bookingId', 'booking_id') ?? '').trim();
  const roomType = String(pick('Room Type', 'roomType', 'room_type') ?? '').trim();
  const roomsRaw = pick('Rooms Booked', 'roomsBooked', 'rooms_booked');
  const status = String(pick('Status', 'status') ?? '').trim();
  const bookingDate = pick('Booking Date', 'bookingDate', 'booking_date');

  if (!bookingId) errors.push('Booking ID is required');
  if (!roomType) errors.push('Room Type is required');
  if (!status) errors.push('Status is required');

  const roomsBooked = Number(roomsRaw);
  if (roomsRaw === undefined || roomsRaw === '') errors.push('Rooms Booked is required');
  else if (!Number.isInteger(roomsBooked) || roomsBooked <= 0) errors.push('Rooms Booked must be a positive whole number');

  if (bookingDate !== undefined && Number.isNaN(Date.parse(bookingDate))) errors.push('Booking Date is not a valid date');

  if (errors.length) return { valid: false, errors };

  return {
    valid: true,
    booking: {
      bookingId,
      roomType,
      roomTypeKey: roomTypeKey(roomType),
      roomsBooked,
      status,
      isConfirmed: status.toLowerCase() === 'confirmed',
      bookingDate: bookingDate ?? null,
    },
  };
}

/** Escape a value for use inside a double-quoted Airtable formula string. */
function airtableString(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

module.exports = { validateBooking, roomTypeKey, airtableString };
