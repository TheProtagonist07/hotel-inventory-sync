// Minimal Airtable REST client for setup scripts and tests (built-in fetch).
// Reads AIRTABLE_TOKEN and AIRTABLE_BASE_ID from the environment; never logs them.

const API = 'https://api.airtable.com/v0';

function env() {
  const token = process.env.AIRTABLE_TOKEN;
  const baseId = process.env.AIRTABLE_BASE_ID;
  if (!token || !baseId) throw new Error('Set AIRTABLE_TOKEN and AIRTABLE_BASE_ID in .env');
  return { token, baseId };
}

async function call(path, { method = 'GET', body } = {}) {
  const { token } = env();
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    // Airtable allows 5 requests/second per base; back off on 429.
    if (res.status === 429 && attempt < 5) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
      continue;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Airtable ${method} ${path.split('?')[0]} → ${res.status}: ${JSON.stringify(json.error || json)}`);
    return json;
  }
}

const tablePath = (table) => `/${env().baseId}/${encodeURIComponent(table)}`;

async function listRecords(table, params = {}) {
  const out = [];
  let offset;
  do {
    const q = new URLSearchParams({ ...params, ...(offset ? { offset } : {}) });
    const page = await call(`${tablePath(table)}?${q}`);
    out.push(...page.records);
    offset = page.offset;
  } while (offset);
  return out;
}

async function createRecords(table, fieldsList) {
  const created = [];
  for (let i = 0; i < fieldsList.length; i += 10) {
    const chunk = fieldsList.slice(i, i + 10).map((fields) => ({ fields }));
    const r = await call(tablePath(table), { method: 'POST', body: { records: chunk, typecast: true } });
    created.push(...r.records);
  }
  return created;
}

async function updateRecords(table, updates) {
  for (let i = 0; i < updates.length; i += 10) {
    await call(tablePath(table), { method: 'PATCH', body: { records: updates.slice(i, i + 10), typecast: true } });
  }
}

async function deleteRecords(table, ids) {
  for (let i = 0; i < ids.length; i += 10) {
    const q = ids.slice(i, i + 10).map((id) => `records[]=${id}`).join('&');
    await call(`${tablePath(table)}?${q}`, { method: 'DELETE' });
  }
}

async function getTables() {
  const { baseId } = env();
  return (await call(`/meta/bases/${baseId}/tables`)).tables;
}

async function createTable(definition) {
  const { baseId } = env();
  return call(`/meta/bases/${baseId}/tables`, { method: 'POST', body: definition });
}

module.exports = { listRecords, createRecords, updateRecords, deleteRecords, getTables, createTable };
