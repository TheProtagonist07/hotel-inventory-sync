// Mock hotel booking API.
//
// Stands in for the client's real booking system. It accepts bookings, keeps
// them in memory, and sends a webhook to n8n for each new booking or status
// change. Like most real booking platforms it RETRIES a webhook when the call
// fails or times out, so n8n can receive the same booking more than once.
// The workflow must handle that without deducting rooms twice.
//
// Zero dependencies: Node's built-in http and fetch.

const http = require('node:http');
const { randomUUID } = require('node:crypto');

const PORT = Number(process.env.BOOKING_API_PORT || 4000);
const WEBHOOK_URL = process.env.N8N_WEBHOOK_URL || 'http://localhost:5678/webhook/booking';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';
const MAX_ATTEMPTS = Number(process.env.WEBHOOK_MAX_ATTEMPTS || 3);
const TIMEOUT_MS = Number(process.env.WEBHOOK_TIMEOUT_MS || 30000);

const bookings = new Map();

function toPayload(b) {
  return {
    'Booking ID': b.id,
    'Room Type': b.roomType,
    'Rooms Booked': b.roomsBooked,
    Status: b.status,
    'Booking Date': b.bookingDate,
  };
}

async function sendWebhook(payload, { attempts = MAX_ATTEMPTS } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-secret': WEBHOOK_SECRET },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await res.json().catch(() => ({}));
      last = { status: res.status, body, attempt };
      // 4xx = n8n understood and rejected it: retrying won't help.
      if (res.status < 500) return last;
    } catch (err) {
      last = { status: 0, body: { error: err.message }, attempt };
    }
    await new Promise((r) => setTimeout(r, 250 * attempt));
  }
  return last;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); }
    });
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    // List bookings
    if (req.method === 'GET' && url.pathname === '/bookings') {
      return send(res, 200, [...bookings.values()]);
    }

    // Create a booking -> webhook to n8n
    if (req.method === 'POST' && url.pathname === '/bookings') {
      const input = await readJson(req);
      const booking = {
        id: input.id || `BK-${randomUUID().slice(0, 8).toUpperCase()}`,
        roomType: input.roomType,
        roomsBooked: input.roomsBooked,
        status: input.status || 'Pending',
        bookingDate: input.bookingDate || new Date().toISOString().slice(0, 10),
      };
      bookings.set(booking.id, booking);
      const webhook = await sendWebhook(toPayload(booking));
      return send(res, 201, { booking, webhook });
    }

    // Change status (e.g. Pending -> Confirmed) -> webhook to n8n
    const m = url.pathname.match(/^\/bookings\/([^/]+)\/status$/);
    if (req.method === 'PATCH' && m) {
      const booking = bookings.get(decodeURIComponent(m[1]));
      if (!booking) return send(res, 404, { error: 'booking not found' });
      const { status } = await readJson(req);
      booking.status = status;
      const webhook = await sendWebhook(toPayload(booking));
      return send(res, 200, { booking, webhook });
    }

    // Re-send an existing booking's webhook, as a platform retry would
    const r = url.pathname.match(/^\/bookings\/([^/]+)\/resend$/);
    if (req.method === 'POST' && r) {
      const booking = bookings.get(decodeURIComponent(r[1]));
      if (!booking) return send(res, 404, { error: 'booking not found' });
      const webhook = await sendWebhook(toPayload(booking), { attempts: 1 });
      return send(res, 200, { booking, webhook });
    }

    // Send any raw payload (used by tests for malformed bookings)
    if (req.method === 'POST' && url.pathname === '/raw-webhook') {
      const payload = await readJson(req);
      return send(res, 200, { webhook: await sendWebhook(payload, { attempts: 1 }) });
    }

    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 400, { error: err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Mock booking API on http://localhost:${PORT} → webhook ${WEBHOOK_URL}`));
}

module.exports = { server, sendWebhook };
