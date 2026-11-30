import { splitSentences } from './util.js';

// Hard content rules, enforced right before publishing:
//   1. no currency or market-size figures
//   2. at most one percentage figure (the growth stat), or none
//   3. no em dashes, en dashes or double hyphens

export const CURRENCY_RE = new RegExp(
  [
    '[$\u20ac\u00a3\u00a5\u20b9\u20a9\u20bd]',
    '\\b(?:US\\$|USD|EUR|GBP|INR|JPY|CNY|RMB|AUD|CAD|SGD|AED|CHF|HKD|KRW|BRL|ZAR|Rs\\.?)\\s?\\d',
    '\\d[\\d,.]*\\s?(?:USD|EUR|GBP|INR|dollars?|euros?|rupees?|yen|yuan)\\b',
    '\\b\\d[\\d,.]*\\s?(?:million|billion|trillion|mn|bn|mln|crore|lakh)\\b',
    '\\b(?:million|billion|trillion|crore|lakh)s?\\b',
    '\\bvalued at\\b',
    '\\bmarket (?:size|value|valuation|worth|revenue)\\b',
    '\\brevenues? of\\b',
  ].join('|'),
  'i',
);

export function countPercents(text) {
  const s = String(text ?? '');
  return (s.match(/%/g) || []).length + (s.match(/\d\s*per ?cent\b/gi) || []).length;
}

/** Link targets and bare URLs are ignored by every rule (a URL may legitimately contain %28 or "million"). */
export function stripUrls(text) {
  return String(text ?? '').replace(/\]\([^)]*\)/g, ']').replace(/https?:\/\/[^\s)\]]+/g, '');
}

export function isCleanSentence(sentence) {
  const plain = stripUrls(sentence);
  return !CURRENCY_RE.test(plain) && countPercents(plain) === 0;
}

const RANGE_DASH_RE = /(\d)\s*[\u2012\u2013\u2014\u2015]\s*(\d)/g;
const DASH_RE = /\s*[\u2012\u2013\u2014\u2015\u2e3a\u2e3b\ufe58]\s*/g;
const DOUBLE_HYPHEN_RE = /\s*(?<!-)--(?!-)\s*/g;

/** 2024 to 2031 for number ranges, a comma everywhere else. */
export function replaceDashes(text) {
  return String(text ?? '')
    .replace(RANGE_DASH_RE, '$1 to $2')
    .replace(DASH_RE, ', ')
    .replace(DOUBLE_HYPHEN_RE, ', ')
    .replace(/,\s*([.!?;:,)\]])/g, '$1')
    .replace(/([(\[])\s*,\s*/g, '$1')
    .replace(/[ \t]{2,}/g, ' ');
}

function mapOutsideUrls(text, fn) {
  return String(text ?? '')
    .split(/(\]\([^)]*\)|https?:\/\/[^\s)\]]+)/g)
    .map((part, i) => (i % 2 ? part : fn(part)))
    .join('');
}

export function sanitizeText(text) {
  return mapOutsideUrls(text, replaceDashes).replace(/^\s*,\s*/, '').trim();
}

export function sanitizeTitle(title, fallback) {
  let t = sanitizeText(title).replace(/[,;:\s]+$/, '');
  if (CURRENCY_RE.test(t) || countPercents(t) > 0) t = fallback;
  return sanitizeText(t).replace(/[$%]/g, '').replace(/\s{2,}/g, ' ').trim();
}

/** Markdown link with characters that would break the syntax encoded. */
export function mdLink(text, url) {
  const label = String(text ?? '').replace(/\[/g, '(').replace(/\]/g, ')').replace(/\s+/g, ' ').trim();
  const href = String(url ?? '').trim().replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/"/g, '%22');
  return `[${label}](${href})`;
}

/**
 * Sentence-level pass over finished Markdown. Drops any sentence with a currency or
 * valuation figure, keeps at most `maxPercent` percentage figures, replaces dashes,
 * and removes headings left without content.
 */
export function sanitizeMarkdown(markdown, { maxPercent = 1 } = {}) {
  let percentUsed = 0;
  const removed = [];
  const out = [];

  for (const line of String(markdown ?? '').replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) {
      out.push('');
      continue;
    }
    const m = /^(\s*(?:#{1,6}\s+|[-*]\s+|\d+\.\s+)?)([\s\S]*)$/.exec(line);
    const prefix = m[1];
    const isHeading = prefix.trim().startsWith('#');
    const parts = isHeading ? [m[2]] : splitSentences(m[2]);
    const kept = [];
    for (const sentence of parts) {
      const plain = stripUrls(sentence);
      if (CURRENCY_RE.test(plain)) {
        removed.push(sentence);
        continue;
      }
      const pc = countPercents(plain);
      if (pc > 0) {
        if (isHeading || percentUsed + pc > maxPercent) {
          removed.push(sentence);
          continue;
        }
        percentUsed += pc;
      }
      kept.push(sentence);
    }
    if (!kept.length) continue;
    const text = mapOutsideUrls(kept.join(' '), replaceDashes).replace(/^\s*,\s*/, '').trim();
    if (!text || /^\*\*[^*]*\*\*:?$/.test(text)) continue;
    out.push(prefix + text);
  }

  const lines = [];
  for (let i = 0; i < out.length; i++) {
    if (/^\s*#{1,6}\s/.test(out[i])) {
      let j = i + 1;
      while (j < out.length && !out[j].trim()) j++;
      if (j >= out.length || /^\s*#{1,6}\s/.test(out[j])) continue;
    }
    lines.push(out[i]);
  }

  return { markdown: `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`, removed, percentUsed };
}

/** Final gate. Anything returned here blocks publishing for that platform. */
export function findViolations({ title = '', markdown = '', html = '' }, { maxPercent = 1 } = {}) {
  const issues = [];
  const htmlText = String(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  const texts = { title: String(title), markdown: stripUrls(markdown), html: htmlText };
  for (const [name, text] of Object.entries(texts)) {
    const limit = name === 'title' ? 0 : maxPercent;
    if (/[\u2012\u2013\u2014\u2015\u2e3a\u2e3b\ufe58]/.test(text)) issues.push(`${name} contains an en or em dash`);
    if (/(?<!-)--(?!-)/.test(text)) issues.push(`${name} contains a double hyphen`);
    if (CURRENCY_RE.test(text)) issues.push(`${name} contains a currency or valuation figure`);
    const pc = countPercents(text);
    if (pc > limit) issues.push(`${name} has ${pc} percentage figure(s), limit is ${limit}`);
  }
  return issues;
}
