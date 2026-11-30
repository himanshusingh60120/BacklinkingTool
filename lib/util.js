import zlib from 'node:zlib';

export const DEFAULT_SHEET_ID = '1X7R339xhh-o-2A8_cjqyMGHsdbk5aM2UpQi7ps_tOW0';

/** Read an environment variable. Blank values count as missing. */
export function env(name, fallback = '') {
  const value = process.env[name];
  if (value === undefined || value === null) return fallback;
  const trimmed = String(value).trim();
  return trimmed === '' ? fallback : trimmed;
}

export function envBool(name, fallback = false) {
  const value = env(name);
  if (!value) return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}

export function envInt(name, fallback) {
  const n = parseInt(env(name), 10);
  return Number.isFinite(n) ? n : fallback;
}

export function missingEnv(keys) {
  return keys.filter((key) => !env(key));
}

export function truncate(text, max = 300) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Deterministic hashing and pseudo random numbers: the same input always gives the same output.

export function fnv1a(input) {
  const str = String(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32 seeded from a string. */
export function makeRng(seed) {
  let state = fnv1a(seed) || 1;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const shuffle = (list) => {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  return {
    next,
    shuffle,
    pick: (list) => list[Math.floor(next() * list.length)],
    pickN: (list, n) => shuffle(list).slice(0, n),
  };
}

export function shortHash(input, len = 6) {
  return fnv1a(input).toString(36).padStart(len, '0').slice(-len);
}

export function slugify(text, max = 60) {
  return String(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

// URLs and domains

export function hostKey(input) {
  try {
    return new URL(String(input).trim()).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** kingsresearch.com becomes kingsresearch_com */
export function tabNameForDomain(domain) {
  const name = String(domain).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return (name || 'unknown_site').slice(0, 90);
}

/** Normalised key used for "already processed?" checks (ignores protocol, www, trailing slash, hash). */
export function normUrl(input) {
  try {
    const u = new URL(String(input).trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '') || '/';
    return `${host}${path}${u.search}`;
  } catch {
    return String(input || '').trim().toLowerCase();
  }
}

/** https://site.com/pet-food-market-1234 becomes "Pet Food Market" */
export function slugToWords(url) {
  try {
    const segments = new URL(url).pathname.split('/').filter(Boolean);
    const last = decodeURIComponent(segments.pop() || '');
    return last
      .replace(/\.[a-z0-9]+$/i, '')
      .split(/[-_+]+/)
      .filter((w) => w && !/^\d+$/.test(w))
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  } catch {
    return '';
  }
}

// Text helpers

export function splitSentences(text) {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+(?=["'(\[*]?[A-Z0-9])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  mdash: '\u2014', ndash: '\u2013', minus: '-', hellip: '...', rsquo: "'", lsquo: "'", sbquo: "'",
  rdquo: '"', ldquo: '"', bdquo: '"', laquo: '"', raquo: '"', bull: '', middot: '', copy: '', reg: '',
  trade: '', euro: '\u20ac', pound: '\u00a3', yen: '\u00a5', cent: '', deg: ' degrees', times: 'x',
};

function fromCodePoint(n) {
  try {
    return n === 160 ? ' ' : String.fromCodePoint(n);
  } catch {
    return '';
  }
}

export function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#(\d+);/g, (_, d) => fromCodePoint(parseInt(d, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z][a-z0-9]*);/gi, (match, name) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : match;
    });
}

// Network

export function userAgent() {
  const email = env('CONTACT_EMAIL');
  return email ? `BacklinkingTool/1.0 (contact: ${email})` : 'BacklinkingTool/1.0';
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { redirect: 'follow', ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s: ${url}`);
    const cause = err && err.cause ? ` (${err.cause.code || err.cause.message || err.cause})` : '';
    throw new Error(`Network error for ${url}: ${err && err.message ? err.message : err}${cause}`);
  } finally {
    clearTimeout(timer);
  }
}

/** GET a URL as text. Handles gzipped sitemap files (.xml.gz). */
export async function fetchText(url, { timeoutMs = 15000, headers = {} } = {}) {
  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        'User-Agent': env('FETCH_USER_AGENT', userAgent()),
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.8',
        ...headers,
      },
    },
    timeoutMs,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const gzipped = buffer.length > 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
  return (gzipped ? zlib.gunzipSync(buffer) : buffer).toString('utf8');
}
