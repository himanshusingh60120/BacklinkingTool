import { decodeEntities, env, envInt, fetchText, hostKey, normUrl } from './util.js';

// Sitemap ingestion: nested <sitemapindex> files, .xml.gz files, non-page filtering, freshness ranking.

const ASSET_EXT = /\.(jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|heic|pdf|docx?|xlsx?|pptx?|csv|zip|rar|7z|gz|tar|mp4|m4v|mov|webm|avi|mp3|wav|ogg|css|js|mjs|json|xml|txt|rss|atom|woff2?|ttf|eot)$/i;

const NON_PAGE = [
  /\/tags?\//i,
  /\/category\//i,
  /\/categories\//i,
  /\/feed(\/|$)/i,
  /\/rss(\/|$)/i,
  /\/atom(\/|$)/i,
  /\/page\/\d+/i,
  /[?&](page|paged|pg|p)=\d+/i,
  /\/author\//i,
  /\/attachment\//i,
  /\/wp-(content|json|admin|includes)\//i,
  /[?&]replytocom=/i,
  /\/amp\/?$/i,
  /\/search(\/|\?|$)/i,
  /\/(cart|checkout|login|signin|register|my-account)\/?$/i,
];

// Child sitemaps that never hold article pages (matched against the file name only).
const SKIP_CHILD = /(^|[-_])(image|video|tag|tags|post_tag|category|categories|author|attachment)s?([-_.]|$)/i;

function blocks(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) out.push(m[1]);
  return out;
}

function tagText(block, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  if (!m) return '';
  return decodeEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim();
}

function parseDate(value) {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

function lastSegment(url) {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).pop() || '';
  } catch {
    return String(url);
  }
}

/** Newest <lastmod> first; entries without a date keep their original order after dated ones. */
function byFreshness(a, b) {
  const aHas = a.lastmod !== null && a.lastmod !== undefined;
  const bHas = b.lastmod !== null && b.lastmod !== undefined;
  if (aHas && bHas) return b.lastmod - a.lastmod || a.order - b.order;
  if (aHas) return -1;
  if (bHas) return 1;
  return a.order - b.order;
}

/** Accepts a sitemap URL, or a bare domain (then robots.txt "Sitemap:" or /sitemap.xml is used). */
export async function resolveSitemapUrl(input) {
  const u = new URL(String(input).trim());
  if (u.pathname && u.pathname !== '/') return u.href;
  try {
    const robots = await fetchText(`${u.origin}/robots.txt`, { timeoutMs: 8000 });
    const m = /^\s*sitemap:\s*(\S+)/im.exec(robots);
    if (m) return m[1];
  } catch {
    // no robots.txt, fall back below
  }
  return `${u.origin}/sitemap.xml`;
}

export async function collectSitemapUrls(sitemapUrl, { log = () => {} } = {}) {
  const maxChildren = Math.max(1, envInt('SITEMAP_MAX_CHILDREN', 15));
  const seen = new Set();

  async function walk(url, depth) {
    if (seen.has(url) || depth > 3) return [];
    seen.add(url);
    const xml = await fetchText(url, { timeoutMs: 20000 });

    if (/<sitemapindex[\s>]/i.test(xml)) {
      const children = blocks(xml, 'sitemap')
        .map((b, order) => ({ loc: tagText(b, 'loc'), lastmod: parseDate(tagText(b, 'lastmod')), order }))
        .filter((c) => c.loc && !SKIP_CHILD.test(lastSegment(c.loc)));
      children.sort(byFreshness);
      const picked = children.slice(0, maxChildren);
      log(`Sitemap index lists ${children.length} page sitemap(s); reading the ${picked.length} most recent.`);
      const out = [];
      for (let i = 0; i < picked.length; i += 4) {
        const batch = await Promise.all(
          picked.slice(i, i + 4).map((c) =>
            walk(c.loc, depth + 1).catch((err) => {
              log(`Skipped ${c.loc}: ${err.message}`);
              return [];
            }),
          ),
        );
        for (const list of batch) out.push(...list);
      }
      return out;
    }

    if (!/<urlset[\s>]/i.test(xml)) throw new Error(`Not a sitemap (no <urlset> or <sitemapindex> found): ${url}`);
    return blocks(xml, 'url')
      .map((b) => ({ url: tagText(b, 'loc'), lastmod: parseDate(tagText(b, 'lastmod')) }))
      .filter((e) => e.url);
  }

  const list = await walk(sitemapUrl, 0);
  return list.map((entry, order) => ({ ...entry, order }));
}

/** Keeps real page URLs on the sitemap's own domain and drops images, feeds, tags, pagination and so on. */
export function filterPageUrls(entries, sitemapUrl, hostOverride = '') {
  const host = hostOverride || hostKey(sitemapUrl);
  const extra = env('SITEMAP_EXCLUDE_PATTERNS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    let u;
    try {
      u = new URL(entry.url);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    if (hostKey(u.href) !== host) continue;
    if (u.pathname === '/' || ASSET_EXT.test(u.pathname)) continue;
    if (NON_PAGE.some((re) => re.test(u.href))) continue;
    if (extra.some((p) => u.href.includes(p))) continue;
    const key = normUrl(u.href);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...entry, url: u.href });
  }
  // Sitemap hosted on a different host (CDN) than the pages: fall back to the pages' host.
  if (!out.length && entries.length && !hostOverride) {
    const pageHost = hostKey(entries[0].url);
    if (pageHost && pageHost !== host) return filterPageUrls(entries, sitemapUrl, pageHost);
  }
  return out;
}

export function rankFresh(entries) {
  return entries.slice().sort(byFreshness);
}
