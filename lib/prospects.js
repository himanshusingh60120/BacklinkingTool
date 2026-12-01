import * as sheets from './sheets.js';
import { collectSitemapUrls, filterPageUrls, rankFresh, resolveSitemapUrl } from './sitemap.js';
import { extractPage, slugOnlySource } from './extract.js';
import { deriveTopic } from './builder.js';
import { sanitizeText } from './sanitize.js';
import { searchProvider, searchProviderLabel, webSearch } from './search.js';
import { decodeEntities, env, envInt, fetchText, hostKey, makeRng, normUrl, sleep, tabNameForDomain, truncate } from './util.js';

// Prospect finder.
// For each report page: search for sites that accept guest posts (write for us, guest post guidelines,
// contributor and submission pages), find their guidelines or contact page and email, score them, and
// write a ready-to-send pitch (subject, body, one-click Gmail draft link) to the _Prospects tab.
// By default ONLY guest post sites are kept (PROSPECT_TYPES=guest_post), and education domains
// (.edu, .ac.xx, universities, colleges, schools) are always skipped.
// Nothing is ever sent automatically: the team reviews each row and sends it.

export const PROSPECTS_TAB = '_Prospects';
export const PROSPECT_HEADERS = [
  'Found_Date', 'Source_Domain', 'Report_URL', 'Topic', 'Prospect_Site', 'Prospect_URL', 'Type', 'Score',
  'Contact_Page', 'Contact_Email', 'Email_Subject', 'Email_Body', 'Gmail_Draft_Link', 'Outreach_Status', 'Owner', 'Notes',
];
export const SCANS_TAB = '_Prospect_Scans';
export const SCAN_HEADERS = ['Scan_Date', 'Source_Domain', 'Report_URL', 'Topic', 'Searches_Run', 'Prospects_Added', 'Notes'];

const TYPE_LABEL = { guest_post: 'Guest post', resource_page: 'Resource page', blog: 'Industry blog', directory: 'Directory', industry_site: 'Industry site' };
const TYPE_BASE_SCORE = { guest_post: 45, resource_page: 35, blog: 25, directory: 20, industry_site: 15 };

// Guest post searches come first; other types are only searched when PROSPECT_TYPES allows them.
const QUERY_PLAN = [
  { type: 'guest_post', build: (t) => `"${t}" "write for us"` },
  { type: 'guest_post', build: (t) => `${t} "guest post" guidelines` },
  { type: 'guest_post', build: (t) => `"${t}" "submit a guest post"` },
  { type: 'guest_post', build: (t) => `${t} "become a contributor"` },
  { type: 'resource_page', build: (t) => `${t} resources "useful links"` },
  { type: 'blog', build: (t) => `${t} industry blog` },
  { type: 'directory', build: (t) => `${t} companies directory` },
];
// Looser search used once when a niche topic returns fewer than 3 usable sites.
const BROAD_GUEST_QUERY = (t) => `${t} write for us guest post`;

// Never prospects: big platforms, research publishers (competitors), press release wires.
const EXCLUDED_DOMAINS = [
  'wikipedia.org', 'wikimedia.org', 'youtube.com', 'facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'linkedin.com',
  'pinterest.com', 'reddit.com', 'quora.com', 'tiktok.com', 'medium.com', 'substack.com', 'github.com', 'slideshare.net',
  'scribd.com', 'issuu.com', 'apple.com', 'microsoft.com', 'bing.com', 'msn.com', 'duckduckgo.com', 'archive.org',
  'researchgate.net', 'academia.edu', 'sciencedirect.com', 'springer.com', 'nih.gov', 'wiley.com', 'tandfonline.com',
  'coursera.org', 'udemy.com', 'edx.org', 'khanacademy.org', 'chegg.com', 'coursehero.com', 'studocu.com',
  'grandviewresearch.com', 'marketsandmarkets.com', 'fortunebusinessinsights.com', 'mordorintelligence.com', 'precedenceresearch.com',
  'alliedmarketresearch.com', 'researchandmarkets.com', 'imarcgroup.com', 'statista.com', 'gminsights.com', 'technavio.com',
  'transparencymarketresearch.com', 'futuremarketinsights.com', 'factmr.com', 'persistencemarketresearch.com',
  'verifiedmarketresearch.com', 'coherentmarketinsights.com', 'marketresearchfuture.com', 'databridgemarketresearch.com',
  'straitsresearch.com', 'skyquestt.com', 'polarismarketresearch.com', 'expertmarketresearch.com', 'businessresearchinsights.com',
  'thebusinessresearchcompany.com', 'zionmarketresearch.com', 'emergenresearch.com', 'reportsanddata.com', 'marketresearch.com',
  'giiresearch.com', 'gii.co.jp', 'towardshealthcare.com', 'novaoneadvisor.com', 'sphericalinsights.com', 'market.us',
  'snsinsider.com', 'kbvresearch.com', 'acumenresearchandconsulting.com', 'vantagemarketresearch.com', 'custommarketinsights.com',
  'maximizemarketresearch.com', 'cognitivemarketresearch.com', 'htfmarketintelligence.com', 'qyresearch.com', '360iresearch.com',
  'idtechex.com', 'frost.com', 'gartner.com', 'idc.com', 'forrester.com', 'mckinsey.com', 'deloitte.com', 'pwc.com', 'kpmg.com',
  'ey.com', 'bcg.com', 'globenewswire.com', 'prnewswire.com', 'businesswire.com', 'einpresswire.com', 'openpr.com',
  'newswire.com', 'accessnewswire.com', 'prweb.com', 'issuewire.com', 'whatech.com', 'benzinga.com', 'marketwatch.com',
];
const EXCLUDED_PATTERNS = [/(^|\.)amazon\.[a-z.]+$/, /(^|\.)google\.[a-z.]+$/, /(^|\.)ebay\.[a-z.]+$/, /(^|\.)yahoo\.[a-z.]+$/];

// Education domains are always skipped: .edu, .edu.xx, .ac.xx, k12, school and university sites.
const EDUCATION_HOST_RE = /(\.edu$|\.edu\.[a-z]{2}$|\.ac\.[a-z]{2}$|\.k12\.|\.sch\.[a-z]{2}$|\.(school|university|college|academy|education|courses)$|universit|college|school|academy|campus|\bk12\b)/i;

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'market', 'global', 'industry', 'based', 'system', 'systems', 'services', 'devices', 'solutions']);

const GUEST_STRONG_RE = /(write[-_ ]?for[-_ ]?us|guest[-_ ]?post|guest[-_ ]?blog|submission[-_ ]guidelines|become[-_ ]an?[-_ ](author|contributor))/i;
const GUEST_URL_RE = /(write[-_ ]?for[-_ ]?us|guest|contribut|submit|submission)/i;
const RESOURCE_RE = /(resources|useful[-_ ]links|helpful[-_ ]links|link[-_ ]?list|recommended[-_ ](sites|links|reading)|further[-_ ]reading)/i;
const DIRECTORY_RE = /(directory|directories|listings?\b|list of (companies|vendors|suppliers|manufacturers)|top (companies|vendors|suppliers|manufacturers)|vendors|suppliers)/i;
const BLOG_RE = /(\/blog|\/news|\/articles?\/|\/insights|\bblog\b|\bnews\b|magazine|journal|digest|\btoday\b|\btimes\b|weekly)/i;

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function urlPath(u) {
  try {
    return new URL(u).pathname;
  } catch {
    return '';
  }
}

function allowedTypes() {
  const list = env('PROSPECT_TYPES', 'guest_post')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter((s) => TYPE_LABEL[s]);
  return new Set(list.length ? list : ['guest_post']);
}

export function isExcludedHost(host, sourceDomain = '') {
  if (EDUCATION_HOST_RE.test(host)) return true;
  const extra = env('PROSPECT_EXCLUDE_DOMAINS')
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^www\./, ''))
    .filter(Boolean);
  const list = [...EXCLUDED_DOMAINS, ...extra];
  if (sourceDomain) list.push(sourceDomain);
  if (list.some((d) => host === d || host.endsWith(`.${d}`))) return true;
  return EXCLUDED_PATTERNS.some((re) => re.test(host));
}

function topicKeywords(topic) {
  return [...new Set(topic.coreLower.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)))];
}

function truncateWords(text, max) {
  const s = String(text || '').trim();
  return s.length <= max ? s : s.slice(0, max).replace(/\s+\S*$/, '').replace(/[,;:]$/, '');
}

/** "Best Fitness Apps of 2026 | FitBlog" becomes "Best Fitness Apps of 2026". */
function cleanTitle(title) {
  const first = decodeEntities(String(title || '')).split(/\s+[|\u2013\u2014-]\s+|\s+::\s+|\s+\u00b7\s+/)[0];
  return truncateWords(sanitizeText(first).replace(/["\u201c\u201d]/g, ''), 70);
}

function metaProperty(html, prop) {
  const tag = new RegExp(`<meta\\b[^>]*\\b(?:property|name)\\s*=\\s*["']${prop}["'][^>]*>`, 'i').exec(html);
  if (!tag) return '';
  const c = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag[0]);
  if (!c) return '';
  return decodeEntities(c[1] !== undefined ? c[1] : c[2]).replace(/\s+/g, ' ').trim();
}

/** fitnessblog.com becomes "Fitnessblog"; blog.site.co.uk becomes "Site". */
function prettyHost(host) {
  const parts = host.split('.');
  let i = parts.length - 2;
  if (i > 0 && /^(co|com|org|net|ac|gov|edu)$/.test(parts[i])) i--;
  const base = parts[Math.max(0, i)] || host;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

// Classification and scoring

export function classifyProspect(result, hint = '') {
  const head = `${result.url} ${result.title}`;
  if (GUEST_STRONG_RE.test(`${head} ${result.snippet || ''}`) || GUEST_URL_RE.test(urlPath(result.url))) return 'guest_post';
  if (RESOURCE_RE.test(head)) return 'resource_page';
  if (DIRECTORY_RE.test(head)) return 'directory';
  if (BLOG_RE.test(head)) return 'blog';
  return hint === 'blog' ? 'blog' : 'industry_site';
}

/** 0 to 100: type, topic relevance, URL signals, and whether a contact route was found. */
export function scoreProspect(p, keywords) {
  let score = TYPE_BASE_SCORE[p.type] || 15;
  const hay = `${p.title || ''} ${p.snippet || ''}`.toLowerCase();
  score += Math.min(24, keywords.filter((k) => hay.includes(k)).length * 8);
  if (/(write-for-us|guest|contribut|resources|useful-links)/i.test(urlPath(p.url))) score += 10;
  if (/\.org$/.test(p.host)) score += 3;
  if (p.email) score += 10;
  if (p.contactPage) score += 5;
  if (/(forum|login|signin|sign-in|cart|checkout|\/product\/|\/shop\/|\/tag\/)/i.test(p.url)) score -= 15;
  return clamp(Math.round(score), 0, 100);
}

// Contact discovery

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;
const BAD_EMAIL_RE = /(\.(png|jpe?g|gif|webp|svg|css|js)$|@(example|domain|email|yourdomain|yoursite|sentry|wixpress)\.|noreply|no-reply|donotreply|do-not-reply|^your|^name@|^user@|^test@|^privacy@|^abuse@|^webmaster@|^postmaster@|^legal@|@2x)/i;
const PREFERRED_PREFIXES = ['editor', 'editorial', 'contribute', 'contributor', 'guest', 'submission', 'submit', 'content', 'hello', 'contact', 'info', 'press', 'media', 'marketing', 'team'];

/** Cloudflare "email protection" obfuscation: first byte is the XOR key. */
export function decodeCfEmail(hex) {
  try {
    const key = parseInt(hex.slice(0, 2), 16);
    let out = '';
    for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
    return out;
  } catch {
    return '';
  }
}

export function findEmails(html) {
  const found = new Set();
  const add = (value) => {
    const v = String(value || '').trim().toLowerCase().replace(/^mailto:/, '');
    if (v) found.add(v);
  };
  const source = String(html || '');
  for (const m of source.matchAll(/mailto:([^"'?>\s<]+)/gi)) {
    try {
      add(decodeURIComponent(m[1]));
    } catch {
      add(m[1]);
    }
  }
  for (const m of source.matchAll(/data-cfemail\s*=\s*["']([0-9a-f]+)["']/gi)) add(decodeCfEmail(m[1]));
  for (const m of source.matchAll(/email-protection#([0-9a-f]+)/gi)) add(decodeCfEmail(m[1]));
  const text = decodeEntities(source.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@')
    .replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.');
  for (const m of text.matchAll(EMAIL_RE)) add(m[0]);
  return [...found].filter((e) => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}$/.test(e) && !BAD_EMAIL_RE.test(e) && e.length <= 80);
}

/** Prefers an address on the prospect's own domain with an editorial or general prefix. */
export function pickEmail(emails, host) {
  const unique = [...new Set(emails)].filter((e) => !EDUCATION_HOST_RE.test(e.split('@')[1] || ''));
  if (!unique.length) return '';
  const root = host.split('.').slice(-2).join('.');
  const rank = (email) => {
    const [local, domain] = email.split('@');
    const prefix = PREFERRED_PREFIXES.findIndex((p) => local.startsWith(p));
    return (domain.endsWith(root) ? 0 : 100) + (prefix === -1 ? 50 : prefix);
  };
  return unique.sort((a, b) => rank(a) - rank(b))[0];
}

function linkPriority(text) {
  if (/(write[-_ ]?for[-_ ]?us|guest[-_ ]?post|contribut|submission|submit[-_ ](a[-_ ])?(post|article))/i.test(text)) return 3;
  if (/contact/i.test(text)) return 2;
  if (/(advertis|editorial|work[-_ ]with[-_ ]us)/i.test(text)) return 1;
  return 0;
}

function bestContactLink(html, baseUrl, host) {
  let best = null;
  const re = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    let href;
    try {
      href = new URL(decodeEntities(m[1]), baseUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(href.protocol) || hostKey(href.href) !== host) continue;
    const priority = linkPriority(`${href.pathname} ${m[2].replace(/<[^>]+>/g, ' ')}`);
    if (priority > 0 && (!best || priority > best.priority)) {
      href.hash = '';
      best = { href: href.href, priority };
      if (priority === 3) break;
    }
  }
  return best;
}

async function tryFetch(url) {
  try {
    return await fetchText(url, { timeoutMs: 7000 });
  } catch {
    return '';
  }
}

/**
 * Finds the best contact route for a prospect: guest post guidelines or contact page, plus a public email.
 * guestPage is true when the site has a write-for-us, guest post or contributor page.
 */
async function discoverContact(candidate) {
  const origin = new URL(candidate.url).origin;
  const pageHtml = await tryFetch(candidate.url);
  const info = { siteName: pageHtml ? metaProperty(pageHtml, 'og:site_name') : '', contactPage: '', email: '', guestPage: false };
  const pool = pageHtml ? [pageHtml] : [];

  const pageIsGuest = GUEST_URL_RE.test(urlPath(candidate.url));
  if (pageIsGuest) info.contactPage = candidate.url;
  let best = pageHtml ? bestContactLink(pageHtml, candidate.url, candidate.host) : null;

  if (!pageIsGuest && (!best || best.priority < 3)) {
    const homeHtml = await tryFetch(`${origin}/`);
    if (homeHtml) {
      pool.push(homeHtml);
      const homeBest = bestContactLink(homeHtml, `${origin}/`, candidate.host);
      if (homeBest && (!best || homeBest.priority > best.priority)) best = homeBest;
      if (!info.siteName) info.siteName = metaProperty(homeHtml, 'og:site_name');
    }
  }
  info.guestPage = pageIsGuest || Boolean(best && best.priority === 3);
  if (!info.contactPage && best) info.contactPage = best.href;

  let contactHtml = '';
  if (info.contactPage && info.contactPage !== candidate.url) contactHtml = await tryFetch(info.contactPage);
  if (!info.contactPage) {
    for (const path of ['/contact', '/contact-us']) {
      contactHtml = await tryFetch(`${origin}${path}`);
      if (contactHtml) {
        info.contactPage = `${origin}${path}`;
        break;
      }
    }
  }
  if (contactHtml) pool.push(contactHtml);

  info.email = pickEmail(pool.flatMap((html) => findEmails(html)), candidate.host);
  info.siteName = truncateWords(sanitizeText(info.siteName), 40);
  return info;
}

// Outreach email (deterministic templates, same content rules as the articles: no dashes, no currency)

const IDEAS = [
  (T, M) => (M ? `What Is Driving Demand in the ${T} Market` : `What Is Driving Interest in ${T}`),
  (T) => `How Buyers Should Evaluate ${T} Options Today`,
  (T, M) => `Regional Trends Shaping ${M ? `the ${T} Market` : T}`,
  (T) => `The ${T} Landscape: Key Players and What Sets Them Apart`,
  (T) => `Common Challenges in ${T} Adoption and How to Address Them`,
  (T, M) => `Where ${M ? `the ${T} Market` : T} Is Heading Over the Next Five Years`,
];

function senderInfo(sourceDomain) {
  return {
    name: env('OUTREACH_SENDER_NAME'),
    role: env('OUTREACH_SENDER_ROLE'),
    company: env('OUTREACH_COMPANY', sourceDomain),
    website: env('OUTREACH_WEBSITE', `https://${sourceDomain}`),
  };
}

function signature(s) {
  const lines = ['Best regards,'];
  if (s.name) {
    lines.push(s.name);
    lines.push(s.role ? `${s.role}, ${s.company}` : s.company);
  } else {
    lines.push(`The ${s.company} team`);
  }
  lines.push(s.website);
  return lines.join('\n');
}

export function gmailLink(to, subject, body) {
  const base = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to || '')}&su=${encodeURIComponent(subject)}`;
  const full = `${base}&body=${encodeURIComponent(body)}`;
  return full.length <= 8000 ? full : base;
}

/** Returns { subject, body, gmailLink } tailored to the prospect type. */
export function composeOutreach({ type, siteName, pageTitle = '', topic, reportUrl, sourceDomain, to = '', seed = '' }) {
  const rng = makeRng(seed || `${reportUrl}|${siteName}|${type}`);
  const s = senderInfo(sourceDomain);
  const T = topic.core;
  const t = topic.coreLower;
  const space = topic.isMarket ? 'market' : 'space';
  const site = siteName || 'your site';
  const greeting = siteName ? `Hi ${siteName} team,` : 'Hi there,';
  const pageRef = pageTitle ? `your page "${pageTitle}"` : 'your site';
  const intro = s.name ? `I'm ${s.name}${s.role ? `, ${s.role}` : ''} at ${s.company}.` : `I'm reaching out from the research team at ${s.company}.`;
  let subjects;
  let parts;

  if (type === 'guest_post') {
    const ideas = rng.pickN(IDEAS, 3).map((idea) => idea(T, topic.isMarket));
    subjects = [`Guest post idea for ${site}: ${ideas[0]}`, `Article pitch for ${site} readers`, `Contributor pitch: ${T} insights for ${site}`];
    parts = [
      greeting,
      `I came across ${pageRef} while researching ${t}, and I would love to contribute an article for your readers.`,
      `${intro} We follow the ${t} ${space} closely, so I can offer practical, research-backed insight rather than a sales pitch. A few ideas:`,
      ideas.map((idea, i) => `${i + 1}. ${idea}`).join('\n'),
      `Each piece would be original, written only for ${site}, and would follow your guidelines. Where it genuinely helps the reader, I would reference our research, such as:\n${reportUrl}`,
      'Would any of these work for you? I am also happy to write on a topic you suggest.',
      signature(s),
    ];
  } else if (type === 'resource_page') {
    subjects = [
      `Suggestion for your ${t} resources`,
      `A ${t} resource for your readers`,
      pageTitle ? `Quick suggestion for "${truncateWords(pageTitle, 45)}"` : `Resource suggestion for ${site}`,
    ];
    parts = [
      greeting,
      `I was reading ${pageRef}, and it is a genuinely useful collection for anyone following ${t}.`,
      `${intro} We recently published an in-depth analysis of the ${t} ${space}, covering segments, regional trends and the companies shaping it:\n${reportUrl}`,
      'If you think it would help your readers, it could be a good addition to the page. Either way, thank you for keeping such a helpful list up to date.',
      signature(s),
    ];
  } else if (type === 'directory') {
    subjects = [`Listing request: ${s.company} for ${t} research`, `Adding ${s.company} to your directory`];
    parts = [
      greeting,
      `I found ${pageRef} while looking for ${t} resources and would like to request a listing for ${s.company}.`,
      `${s.company} publishes independent research on the ${t} ${space}, including segment and regional analysis. Our report page is here:\n${reportUrl}`,
      ['Suggested listing details:', `Name: ${s.company}`, `Website: ${s.website}`, `Category: ${T} research and analysis`].join('\n'),
      'Please let me know if you need anything else to complete the listing.',
      signature(s),
    ];
  } else {
    subjects = [`${T} research you are welcome to cite`, `Fresh ${t} insights for ${site}`, `Data for your next ${t} article`];
    parts = [
      greeting,
      `I enjoyed ${pageRef} and thought our latest research on ${t} could be useful for your future coverage.`,
      `${intro} Our recent analysis of the ${t} ${space} covers demand drivers, challenges, regional trends and key players:\n${reportUrl}`,
      'You are welcome to reference any of the findings with a link to the source. I can also send a short summary of the key points, or answer questions for an upcoming piece.',
      'Would that be helpful?',
      signature(s),
    ];
  }

  let subject = sanitizeText(rng.pick(subjects));
  if (subject.length > 90) subject = sanitizeText(subjects[1]);
  const body = parts.map((p) => p.split('\n').map((line) => sanitizeText(line)).join('\n')).join('\n\n');
  return { subject, body, gmailLink: gmailLink(to, subject, body) };
}

// Sheet tabs

export async function ensureProspectTabs() {
  let tabs = await sheets.listTabs();
  const missing = [];
  if (!tabs.has(PROSPECTS_TAB)) missing.push({ title: PROSPECTS_TAB, headers: PROSPECT_HEADERS });
  if (!tabs.has(SCANS_TAB)) missing.push({ title: SCANS_TAB, headers: SCAN_HEADERS });
  if (missing.length) {
    try {
      await sheets.createTabs(missing);
    } catch (err) {
      if (!/already exists/i.test(err.message)) throw err;
    }
    tabs = await sheets.listTabs();
  }
  return tabs;
}

async function scannedReports() {
  const rows = await sheets.getValues(`${sheets.quoteTab(SCANS_TAB)}!C2:C`);
  return new Set(rows.map((r) => normUrl(r[0] || '')).filter(Boolean));
}

async function knownHosts() {
  const rows = await sheets.getValues(`${sheets.quoteTab(PROSPECTS_TAB)}!E2:E`);
  return new Set(rows.map((r) => String(r[0] || '').trim().toLowerCase()).filter(Boolean));
}

function requireSearch() {
  if (!searchProvider()) {
    throw new Error('No search API key is set. Add TAVILY_API_KEY (free, 1,000 searches a month), SERPER_API_KEY or BRAVE_API_KEY in Vercel, then redeploy.');
  }
}

function searchSteps(allowed) {
  const guest = QUERY_PLAN.filter((q) => q.type === 'guest_post');
  const others = QUERY_PLAN.filter((q) => q.type !== 'guest_post' && allowed.has(q.type));
  return allowed.has('guest_post') ? [guest[0], ...others, ...guest.slice(1)] : others;
}

// Main steps

/** Picks the freshest report URLs from the sitemap that have not been scanned for prospects yet. */
export async function planProspects({ sitemapUrl, count, log = () => {}, updateIndex = true }) {
  requireSearch();
  const resolved = await resolveSitemapUrl(sitemapUrl);
  const domain = hostKey(resolved);
  if (!domain) throw new Error('That does not look like a valid sitemap URL.');
  const tabs = await ensureProspectTabs();

  const entries = await collectSitemapUrls(resolved, { log });
  const pages = rankFresh(filterPageUrls(entries, resolved));
  const scanned = await scannedReports();
  const fresh = pages.filter((p) => !scanned.has(normUrl(p.url)));
  const picked = fresh.slice(0, Math.max(1, count));

  if (updateIndex && tabs.has(sheets.INDEX_TAB)) {
    const tab = tabNameForDomain(domain);
    const { gid } = await sheets.ensureTab(tab, sheets.PROPERTY_HEADERS);
    await sheets.upsertIndexRow({ domain, sitemapUrl: resolved, tab, gid, lastRun: new Date().toISOString(), status: `Prospects: ${picked.length} report(s) queued` });
  }

  const prospectsTab = tabs.get(PROSPECTS_TAB);
  return {
    domain,
    sitemapUrl: resolved,
    provider: searchProviderLabel(),
    sheetUrl: sheets.sheetUrl(prospectsTab ? prospectsTab.gid : ''),
    totals: { pages: pages.length, scanned: pages.length - fresh.length, fresh: fresh.length },
    picked: picked.map((p) => ({ url: p.url, lastmod: p.lastmod ? new Date(p.lastmod).toISOString().slice(0, 10) : '' })),
  };
}

/** Runs the searches for one report, checks the best candidates and writes the guest post sites to _Prospects. */
export async function findProspectsForReport(reportUrl) {
  requireSearch();
  await ensureProspectTabs();
  const sourceDomain = hostKey(reportUrl);
  const allowed = allowedTypes();

  let source;
  try {
    source = await extractPage(reportUrl);
  } catch {
    source = slugOnlySource(reportUrl);
  }
  const topic = deriveTopic(source);
  const keywords = topicKeywords(topic);
  const known = await knownHosts();
  const candidates = new Map();
  const notes = [];
  let searchesRun = 0;
  let skippedEducation = 0;
  let stopped = false;

  const collect = (results, hint) => {
    for (const r of results) {
      let u;
      try {
        u = new URL(r.url);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(u.protocol) || /\.(pdf|docx?|xlsx?|pptx?)$/i.test(u.pathname)) continue;
      const host = hostKey(u.href);
      if (!host || known.has(host) || candidates.has(host)) continue;
      if (EDUCATION_HOST_RE.test(host)) {
        skippedEducation++;
        continue;
      }
      if (isExcludedHost(host, sourceDomain)) continue;
      const candidate = { host, url: u.href, title: cleanTitle(r.title), snippet: r.snippet || '', type: classifyProspect(r, hint), email: '', contactPage: '', siteName: '', guestPage: false };
      candidate.score = scoreProspect(candidate, keywords);
      candidates.set(host, candidate);
    }
  };

  const runSearch = async (query, hint) => {
    try {
      collect(await webSearch(query, { count: 10 }), hint);
      searchesRun++;
    } catch (err) {
      notes.push(`Search failed (${query}): ${err.message}`);
      if (/\b(401|402|403|429)\b|quota|credit|limit/i.test(err.message)) stopped = true;
    }
    await sleep(600);
  };

  const steps = searchSteps(allowed).slice(0, clamp(envInt('PROSPECT_SEARCHES_PER_REPORT', 3), 1, QUERY_PLAN.length));
  for (const step of steps) {
    if (stopped) break;
    await runSearch(step.build(topic.coreLower), step.type);
  }
  const usable = () => [...candidates.values()].filter((c) => allowed.has(c.type)).length;
  if (!stopped && searchesRun > 0 && allowed.has('guest_post') && usable() < 3) {
    await runSearch(BROAD_GUEST_QUERY(topic.coreLower), 'guest_post');
  }

  // Allowed types first; other sites still get checked because many blogs link to a write-for-us page.
  const shortlist = [...candidates.values()]
    .sort((a, b) => Number(allowed.has(b.type)) - Number(allowed.has(a.type)) || b.score - a.score)
    .slice(0, clamp(envInt('PROSPECT_MAX_PER_REPORT', 6), 1, 15));
  for (let i = 0; i < shortlist.length; i += 3) {
    await Promise.all(
      shortlist.slice(i, i + 3).map(async (c) => {
        try {
          Object.assign(c, await discoverContact(c));
        } catch {
          // keep the candidate without contact details
        }
        if (c.guestPage && allowed.has('guest_post')) c.type = 'guest_post';
        c.score = scoreProspect(c, keywords);
      }),
    );
  }

  const minScore = envInt('PROSPECT_MIN_SCORE', 30);
  const accepted = shortlist.filter((c) => allowed.has(c.type) && c.score >= minScore).sort((a, b) => b.score - a.score);
  if (skippedEducation) notes.push(`Skipped ${skippedEducation} education site(s).`);
  const dropped = shortlist.length - accepted.length;
  if (dropped > 0) notes.push(`Left out ${dropped} site(s) that do not accept guest posts or scored too low.`);

  const today = new Date().toISOString().slice(0, 10);
  const rows = accepted.map((c) => {
    const siteName = c.siteName || prettyHost(c.host);
    const mail = composeOutreach({ type: c.type, siteName, pageTitle: c.title, topic, reportUrl, sourceDomain, to: c.email, seed: `${reportUrl}|${c.host}` });
    c.subject = mail.subject;
    return [
      today, sourceDomain, reportUrl, topic.title, c.host, c.url, TYPE_LABEL[c.type], c.score,
      c.contactPage, c.email, mail.subject, mail.body, mail.gmailLink, 'New', '',
      c.email ? '' : 'No public email found; use the contact or guidelines page.',
    ];
  });

  if (rows.length) await sheets.appendValues(`${sheets.quoteTab(PROSPECTS_TAB)}!A:P`, rows);
  // Only mark the report as scanned when at least one search worked, so quota errors can be retried later.
  if (searchesRun > 0) {
    await sheets.appendValues(`${sheets.quoteTab(SCANS_TAB)}!A:G`, [
      [today, sourceDomain, reportUrl, topic.title, searchesRun, rows.length, truncate(notes.join(' | '), 300)],
    ]);
  }

  return {
    reportUrl,
    topic: topic.title,
    searchesRun,
    provider: searchProviderLabel(),
    prospects: accepted.map((c) => ({
      host: c.host,
      url: c.url,
      type: c.type,
      typeLabel: TYPE_LABEL[c.type],
      score: c.score,
      email: c.email,
      contactPage: c.contactPage,
      subject: c.subject,
    })),
    notes,
  };
}

/** Used by the daily cron when PROSPECT_CRON_COUNT is above 0. */
export async function runProspectsForSitemap({ sitemapUrl, count, deadline }) {
  const plan = await planProspects({ sitemapUrl, count, updateIndex: false });
  let added = 0;
  let reports = 0;
  for (const p of plan.picked) {
    if (Date.now() > deadline) break;
    const result = await findProspectsForReport(p.url);
    added += result.prospects.length;
    reports++;
  }
  return { added, reports };
}
