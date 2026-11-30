import crypto from 'node:crypto';
import { DEFAULT_SHEET_ID, env, fetchWithTimeout, normUrl, sleep } from './util.js';

// Self-building Google Sheets engine. Talks to the Sheets REST API directly
// (service account JWT signed with Node crypto, so no googleapis dependency).

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export const INDEX_TAB = '_Properties_Index';
export const INDEX_HEADERS = ['Domain', 'Sitemap_URL', 'Sheet_Tab', 'Sheet_GID', 'Last_Run', 'Status'];
export const TARGETS_TAB = '_Target_Sites_DB';
export const TARGETS_HEADERS = ['Site_Key', 'Platform', 'Adapter_Type', 'Enabled', 'Notes'];
export const PROPERTY_HEADERS = ['Run_ID', 'Source_URL', 'Target_Platform', 'Published_URL', 'Anchor_Text', 'Status', 'Details'];

export function sheetId() {
  return env('SHEET_ID', DEFAULT_SHEET_ID);
}

export function sheetUrl(gid) {
  const base = `https://docs.google.com/spreadsheets/d/${sheetId()}/edit`;
  return gid === undefined || gid === null || gid === '' ? base : `${base}#gid=${gid}`;
}

export function quoteTab(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}

// Auth

function loadServiceAccount() {
  const raw = env('GOOGLE_SERVICE_ACCOUNT_JSON');
  let email = '';
  let key = '';
  if (raw) {
    let json;
    try {
      json = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    } catch {
      throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON. Paste the whole key file (or its base64).');
    }
    email = json.client_email || '';
    key = json.private_key || '';
  } else {
    email = env('GOOGLE_SERVICE_ACCOUNT_EMAIL');
    key = env('GOOGLE_PRIVATE_KEY');
  }
  if (!email || !key) {
    throw new Error('Google service account is not configured. Set GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_PRIVATE_KEY) in Vercel.');
  }
  key = key.replace(/^"|"$/g, '').replace(/\\n/g, '\n');
  return { email, key };
}

const b64url = (input) => Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

let cachedToken = null;

async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 120 > now) return cachedToken.token;
  const { email, key } = loadServiceAccount();
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }));
  let signature;
  try {
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    signature = signer.sign(key).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  } catch (err) {
    throw new Error(`Could not sign with the service account private key (${err.message}). Check GOOGLE_SERVICE_ACCOUNT_JSON / GOOGLE_PRIVATE_KEY.`);
  }
  const res = await fetchWithTimeout(
    TOKEN_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${signature}` }).toString(),
    },
    15000,
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Google auth failed: ${data.error_description || data.error || `HTTP ${res.status}`}`);
  cachedToken = { token: data.access_token, exp: now + (data.expires_in || 3600) };
  return cachedToken.token;
}

async function sheetsApi(path, { method = 'GET', body, query } = {}) {
  const token = await getAccessToken();
  const qs = query ? `?${(query instanceof URLSearchParams ? query : new URLSearchParams(query)).toString()}` : '';
  const url = `${API_BASE}/${encodeURIComponent(sheetId())}${path}${qs}`;
  let lastError = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetchWithTimeout(
      url,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      20000,
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const message = (data && data.error && data.error.message) || `HTTP ${res.status}`;
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      lastError = message;
      await sleep(1000 * 2 ** attempt + Math.floor(Math.random() * 500));
      continue;
    }
    if (res.status === 403 || res.status === 404) {
      throw new Error(`Google Sheets ${res.status}: ${message}. Check that spreadsheet ${sheetId()} exists and is shared with the service account email as Editor.`);
    }
    throw new Error(`Google Sheets error (${res.status}): ${message}`);
  }
  throw new Error(`Google Sheets kept failing: ${lastError}`);
}

// Tabs

export async function listTabs() {
  const data = await sheetsApi('', { query: { fields: 'sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))' } });
  const tabs = new Map();
  for (const sheet of data.sheets || []) {
    const p = sheet.properties || {};
    tabs.set(p.title, { gid: p.sheetId, rowCount: (p.gridProperties && p.gridProperties.rowCount) || 1000 });
  }
  return tabs;
}

function cellRow(values, bold = false) {
  return {
    values: values.map((v) => ({
      userEnteredValue: { stringValue: String(v ?? '') },
      ...(bold ? { userEnteredFormat: { textFormat: { bold: true } } } : {}),
    })),
  };
}

/** Creates tabs with a bold, frozen header row (and optional seed rows) in ONE batchUpdate call. */
export async function createTabs(specs) {
  const requests = [];
  const ids = {};
  for (const spec of specs) {
    const id = 100000000 + Math.floor(Math.random() * 1000000000);
    ids[spec.title] = id;
    requests.push({ addSheet: { properties: { sheetId: id, title: spec.title, gridProperties: { frozenRowCount: 1 } } } });
    requests.push({
      appendCells: {
        sheetId: id,
        rows: [cellRow(spec.headers, true), ...(spec.rows || []).map((r) => cellRow(r))],
        fields: 'userEnteredValue,userEnteredFormat.textFormat.bold',
      },
    });
  }
  await sheetsApi(':batchUpdate', { method: 'POST', body: { requests } });
  return ids;
}

export async function ensureTab(title, headers) {
  const tabs = await listTabs();
  if (tabs.has(title)) return { gid: tabs.get(title).gid, created: false };
  try {
    const ids = await createTabs([{ title, headers }]);
    return { gid: ids[title], created: true };
  } catch (err) {
    if (!/already exists/i.test(err.message)) throw err;
    const again = await listTabs();
    if (again.has(title)) return { gid: again.get(title).gid, created: false };
    throw err;
  }
}

/** Makes sure _Properties_Index and _Target_Sites_DB exist. Seeds the targets tab on creation. */
export async function ensureControlTabs(seedTargetRows = []) {
  let tabs = await listTabs();
  const missing = [];
  if (!tabs.has(INDEX_TAB)) missing.push({ title: INDEX_TAB, headers: INDEX_HEADERS });
  if (!tabs.has(TARGETS_TAB)) missing.push({ title: TARGETS_TAB, headers: TARGETS_HEADERS, rows: seedTargetRows });
  const created = [];
  if (missing.length) {
    try {
      await createTabs(missing);
      created.push(...missing.map((m) => m.title));
    } catch (err) {
      if (!/already exists/i.test(err.message)) throw err;
    }
    tabs = await listTabs();
  }
  return { tabs, created };
}

// Values

export async function batchGet(ranges) {
  const query = new URLSearchParams();
  for (const r of ranges) query.append('ranges', r);
  query.append('majorDimension', 'ROWS');
  const data = await sheetsApi('/values:batchGet', { query });
  return ranges.map((_, i) => (data.valueRanges && data.valueRanges[i] && data.valueRanges[i].values) || []);
}

export async function getValues(range) {
  const [values] = await batchGet([range]);
  return values;
}

export async function valuesBatchUpdate(data) {
  if (!data.length) return null;
  return sheetsApi('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data } });
}

export async function appendValues(range, values) {
  return sheetsApi(`/values/${encodeURIComponent(range)}:append`, {
    method: 'POST',
    query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
    body: { values },
  });
}

// Control data

const truthy = (v) => /^(true|yes|y|1|on|enabled)$/i.test(String(v ?? '').trim());

export async function readTargets() {
  const rows = await getValues(`${quoteTab(TARGETS_TAB)}!A2:E`);
  return rows
    .filter((r) => r[0] && String(r[0]).trim())
    .map((r) => ({
      siteKey: String(r[0]).trim(),
      platform: String(r[1] || '').trim(),
      adapterType: String(r[2] || r[0]).trim().toLowerCase(),
      enabled: truthy(r[3]),
      notes: String(r[4] || ''),
    }));
}

export async function readIndex() {
  const rows = await getValues(`${quoteTab(INDEX_TAB)}!A2:F`);
  return rows
    .map((r, i) => ({
      row: i + 2,
      domain: String(r[0] || '').trim(),
      sitemapUrl: String(r[1] || '').trim(),
      tab: String(r[2] || '').trim(),
      gid: String(r[3] ?? '').trim(),
      lastRun: String(r[4] || ''),
      status: String(r[5] || ''),
    }))
    .filter((r) => r.domain);
}

export async function upsertIndexRow(entry) {
  const index = await readIndex();
  const existing = index.find((r) => r.domain === entry.domain);
  const values = [[entry.domain, entry.sitemapUrl, entry.tab, String(entry.gid), entry.lastRun, entry.status]];
  if (existing) {
    await valuesBatchUpdate([{ range: `${quoteTab(INDEX_TAB)}!A${existing.row}:F${existing.row}`, values }]);
    return existing.row;
  }
  const res = await appendValues(`${quoteTab(INDEX_TAB)}!A:F`, values);
  const m = /!A(\d+)/.exec((res && res.updates && res.updates.updatedRange) || '');
  return m ? parseInt(m[1], 10) : null;
}

/** URLs already published (skip them) and failure counts (give up after RETRY_LIMIT). */
export async function readProcessed(tab) {
  const rows = await getValues(`${quoteTab(tab)}!B2:F`);
  const published = new Set();
  const failures = new Map();
  for (const r of rows) {
    const key = normUrl(r[0] || '');
    if (!r[0] || !key) continue;
    const status = String(r[4] || '').trim().toLowerCase();
    if (status.startsWith('published')) published.add(key);
    else if (status.startsWith('failed')) failures.set(key, (failures.get(key) || 0) + 1);
  }
  return { published, failures };
}

/**
 * Collects row writes in memory and flushes them with ONE values.batchUpdate call
 * (plus the matching _Properties_Index status cells). Grows a tab first if it is full.
 */
export class RunLogger {
  constructor() {
    this.rows = new Map();
    this.index = new Map();
  }

  add(tab, row) {
    if (!this.rows.has(tab)) this.rows.set(tab, []);
    this.rows.get(tab).push(row.slice(0, 7).map((v) => String(v ?? '')));
  }

  setIndex(domain, fields) {
    this.index.set(domain, { lastRun: fields.lastRun || new Date().toISOString(), status: fields.status || '' });
  }

  async flush() {
    const tabNames = [...this.rows.keys()].filter((t) => this.rows.get(t).length);
    const indexEntries = [...this.index.entries()];
    if (!tabNames.length && !indexEntries.length) return { written: 0 };

    let tabs = await listTabs();
    const missing = tabNames.filter((t) => !tabs.has(t));
    if (missing.length) {
      await createTabs(missing.map((title) => ({ title, headers: PROPERTY_HEADERS })));
      tabs = await listTabs();
    }

    const ranges = tabNames.map((t) => `${quoteTab(t)}!A:A`);
    const withIndex = indexEntries.length > 0 && tabs.has(INDEX_TAB);
    if (withIndex) ranges.push(`${quoteTab(INDEX_TAB)}!A:A`);
    const columns = ranges.length ? await batchGet(ranges) : [];

    const data = [];
    const grow = [];
    let written = 0;
    tabNames.forEach((tab, i) => {
      const rows = this.rows.get(tab);
      const start = Math.max(columns[i].length, 1) + 1;
      const end = start + rows.length - 1;
      const meta = tabs.get(tab);
      if (end > meta.rowCount) grow.push({ appendDimension: { sheetId: meta.gid, dimension: 'ROWS', length: end - meta.rowCount + 500 } });
      data.push({ range: `${quoteTab(tab)}!A${start}:G${end}`, values: rows });
      written += rows.length;
    });

    if (withIndex) {
      const domains = columns[columns.length - 1];
      for (const [domain, f] of indexEntries) {
        const idx = domains.findIndex((r, i) => i > 0 && String((r && r[0]) || '').trim() === domain);
        if (idx < 1) continue;
        data.push({ range: `${quoteTab(INDEX_TAB)}!E${idx + 1}:F${idx + 1}`, values: [[f.lastRun, f.status]] });
      }
    }

    if (grow.length) await sheetsApi(':batchUpdate', { method: 'POST', body: { requests: grow } });
    if (data.length) await valuesBatchUpdate(data);
    this.rows.clear();
    this.index.clear();
    return { written };
  }
}
