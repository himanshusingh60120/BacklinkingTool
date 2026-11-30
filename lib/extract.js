import { decodeEntities, fetchText, slugToWords, splitSentences } from './util.js';

// Pulls the title, headings, qualitative paragraphs and list items from a page,
// plus at most one percentage growth metric. Plain regex parsing, no browser.

const HEADING_NOISE = /(cookie|subscribe|newsletter|sign ?in|log ?in|sign ?up|request (a |free )?sample|buy now|add to cart|contact us|call us|speak to (an )?analyst|download|enquir|inquir|share this|follow us|related (posts|reports|articles)|you may also like|leave a (reply|comment))/i;
const PARAGRAPH_NOISE = /(cookie|subscribe to|newsletter|copyright|all rights reserved|privacy policy|terms (of|and) (use|service)|request (a |free )?sample|speak to (an )?analyst|add to cart|buy now|enable javascript|javascript is disabled)/i;

function textOf(fragment) {
  return decodeEntities(String(fragment || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function metaContent(html, attr, value) {
  const tagRe = new RegExp(`<meta\\b[^>]*\\b${attr}\\s*=\\s*["']${value}["'][^>]*>`, 'i');
  const tag = tagRe.exec(html);
  if (!tag) return '';
  const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag[0]);
  if (!content) return '';
  return textOf(content[1] !== undefined ? content[1] : content[2]);
}

function collectSections(body) {
  const sections = [];
  const seen = new Set();
  let current = { heading: '', paragraphs: [], bullets: [] };
  const flush = () => {
    if (current.heading || current.paragraphs.length || current.bullets.length) sections.push(current);
  };
  const re = /<(h[2-4]|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const tag = m[1].toLowerCase();
    const text = textOf(m[2]);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    if (tag.startsWith('h')) {
      if (text.length < 4 || text.length > 120 || HEADING_NOISE.test(text)) continue;
      flush();
      current = { heading: text, paragraphs: [], bullets: [] };
    } else if (tag === 'p') {
      if (text.length >= 60 && !PARAGRAPH_NOISE.test(text)) current.paragraphs.push(text);
    } else if (text.length >= 25 && text.length <= 260 && !PARAGRAPH_NOISE.test(text)) {
      current.bullets.push(text);
    }
  }
  flush();
  return sections;
}

const paragraphCount = (sections) => sections.reduce((n, s) => n + s.paragraphs.length, 0);

/** For pages whose text is not wrapped in <p> tags. */
function fallbackSections(body) {
  const sentences = splitSentences(textOf(body)).filter((s) => s.length > 50 && s.length < 300 && !PARAGRAPH_NOISE.test(s));
  const paragraphs = [];
  for (let i = 0; i < sentences.length && paragraphs.length < 8; i += 3) paragraphs.push(sentences.slice(i, i + 3).join(' '));
  return paragraphs.length ? [{ heading: '', paragraphs, bullets: [] }] : [];
}

/** First sentence that states a growth rate, e.g. "...a CAGR of 6.2% from 2024 to 2031". */
function findGrowth(texts) {
  const thisYear = new Date().getFullYear();
  for (const text of texts) {
    for (const sentence of splitSentences(text || '')) {
      const m = /(\d{1,2}(?:\.\d{1,2})?)\s?%/.exec(sentence);
      if (!m) continue;
      if (!/(cagr|compound annual|grow|growth|expand|increase|rise|rising|surge)/i.test(sentence)) continue;
      const value = parseFloat(m[1]);
      if (!(value > 0 && value < 60)) continue;
      const years = (sentence.match(/\b20\d{2}\b/g) || []).map(Number);
      const endYear = years.length ? Math.max(...years) : 0;
      return { value: m[1], isCagr: /cagr|compound annual/i.test(sentence), endYear: endYear >= thisYear ? String(endYear) : '' };
    }
  }
  return null;
}

export async function extractPage(url) {
  const raw = await fetchText(url, { timeoutMs: 15000 });
  const html = raw.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ');

  const bodyMatch = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html);
  const bodyFull = bodyMatch ? bodyMatch[1] : html;
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(bodyFull);
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);

  const h1 = h1Match ? textOf(h1Match[1]) : '';
  const title = metaContent(html, 'property', 'og:title') || (titleMatch ? textOf(titleMatch[1]) : '');
  const description = metaContent(html, 'name', 'description') || metaContent(html, 'property', 'og:description');

  const trimmed = bodyFull.replace(/<(nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  let sections = collectSections(trimmed);
  if (paragraphCount(sections) < 2) {
    const wider = collectSections(bodyFull);
    if (paragraphCount(wider) > paragraphCount(sections)) sections = wider;
  }
  if (paragraphCount(sections) < 2) sections = sections.concat(fallbackSections(trimmed));

  if (!h1 && !title && paragraphCount(sections) === 0) {
    throw new Error('Page had no readable title or text (it may be rendered by JavaScript).');
  }

  const allText = [description, ...sections.flatMap((s) => [...s.paragraphs, ...s.bullets])];
  return { url, title, h1, description, sections, growth: findGrowth(allText) };
}

/** Used only when ALLOW_SLUG_FALLBACK=true and the page could not be fetched. */
export function slugOnlySource(url) {
  return { url, title: slugToWords(url), h1: '', description: '', sections: [], growth: null };
}
