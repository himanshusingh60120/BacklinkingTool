import { makeRng, shortHash, slugify, slugToWords, splitSentences } from './util.js';
import { findViolations, isCleanSentence, mdLink, sanitizeMarkdown, sanitizeText, sanitizeTitle } from './sanitize.js';
import { markdownToHtml } from './markdown.js';

// Deterministic, template-based article builder. No AI APIs.
// The same URL + platform always produces the same article; different platforms get different variants.

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

const TAG_STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'of', 'in', 'on', 'to', 'by', 'at', 'or', 'its', 'vs', 'market', 'global', 'industry', 'based', 'how', 'what', 'why']);

const SKIP_HEADINGS = /^(faqs?\b|frequently asked|table of contents|contents$|related|report (scope|snapshot|coverage|details|attributes)|contact|about( us)?$|our (clients|team)|testimonials|why choose|(research )?methodology|key questions|share|tags?$|categories|comments?|leave a (reply|comment)|recent posts|popular|subscribe|newsletter|disclaimer|author|key (companies|players)|companies profiled|list of)/i;

const SELF_REF = /\b(this|the|our|present|following) (report|study|research report|section|page|document)\b|\b(we|our|ours)\b|\bclick\b|\bcontact\b|\bdownload\b|\brequest\b|\bsubscribe\b|https?:\/\//i;

// Templates. Keep them free of dashes, currency and percentages: the sanitizer would strip them anyway.

const MARKET_TITLES = [
  (T) => `What Is Shaping the ${T} Market Right Now`,
  (T) => `${T} Market: Key Shifts Readers Should Know`,
  (T) => `A Practical Guide to the ${T} Market`,
  (T) => `Understanding the ${T} Market: Drivers, Challenges and Next Steps`,
  (T) => `${T}: What Decision Makers Should Watch`,
  (T) => `Inside the ${T} Market: Trends Worth Following`,
  (T) => `The ${T} Market Explained in Plain Terms`,
  (T) => `Where the ${T} Market Is Heading and Why It Matters`,
];

const GENERIC_TITLES = [
  (T) => `${T}: Key Points Worth Knowing`,
  (T) => `A Practical Look at ${T}`,
  (T) => `What Readers Should Know About ${T}`,
  (T) => `${T}: Takeaways and Next Steps`,
  (T) => `Making Sense of ${T}`,
];

const MARKET_ANCHORS = [(t) => `${t} market report`, (t) => `${t} market analysis`, (t) => `${t} market research`, (t) => `${t} market outlook`];

const MARKET_INTROS = [
  ({ Scope }) => `${Scope} has been drawing steady attention from buyers, suppliers and analysts alike. The reasons go beyond headline numbers: shifting customer expectations, new technology and changing regulation are all reshaping how organizations approach it. This article walks through the points that matter most for readers who want a clear, practical picture.`,
  ({ scope }) => `Anyone following ${scope} will have noticed how quickly the conversation is moving. Product choices, sourcing decisions and competitive positioning all look different than they did a few years ago. Below is a reader-friendly summary of what is changing and why it matters.`,
  ({ scope }) => `For many teams, ${scope} is no longer a niche topic. It now influences purchasing plans, product roadmaps and partnership decisions. This overview pulls together the main themes so you can focus on what is genuinely useful.`,
  ({ scope }) => `Keeping up with ${scope} can feel like a full-time job. New entrants, evolving standards and changing demand patterns all compete for attention. Here is a structured look at the essentials, written for people who prefer clarity over jargon.`,
  ({ scope }) => `There is no shortage of commentary about ${scope}, but much of it is hard to act on. This piece takes a different approach: it focuses on the forces that are actually moving the space and on what they mean for the people making decisions within it.`,
];

const GENERIC_INTROS = [
  ({ T }) => `${T} comes up often in planning conversations, yet clear and practical explanations are surprisingly hard to find. This article pulls the key ideas together in plain language so you can decide what matters for your own situation.`,
  ({ t }) => `If you have been reading about ${t}, you have probably noticed that advice varies widely. Below is a structured summary of the main points, with a focus on what you can actually use.`,
  ({ t }) => `This piece offers a reader-friendly look at ${t}: what it involves, why it matters now, and which questions are worth asking before you act.`,
];

const NOTE_LEADS = ['In brief:', 'The short version:', 'Put simply:'];

const CONTEXT_HEADINGS = ['Some Useful Background', 'Setting the Scene', 'The Bigger Picture', 'Background in Brief'];
const WIKI_LEADS = ["For readers new to the subject, Wikipedia's entry on", "As a starting point, Wikipedia's overview of", 'To set the scene, the Wikipedia article on'];
const WIKI_VERBS = ['describes it this way', 'offers a useful definition', 'sums it up like this'];
const MARKET_WIKI_FOLLOW = 'That broad definition is a helpful anchor, but the practical questions are more specific: where demand is coming from, what is slowing adoption, and how competitors are responding.';
const GENERIC_WIKI_FOLLOW = 'That gives useful context, but the practical questions are more specific: what is changing, what still holds true, and what it means for your next decision.';

const MARKET_CONTEXT = [
  ({ Scope }) => `${Scope} sits at the intersection of changing customer needs, technology choices and regulation. Each of these moves at its own pace, which is why the space can look stable one year and very different the next. Understanding how they interact is more useful than tracking any single headline.`,
  ({ scope }) => `To make sense of ${scope}, it helps to separate short-term noise from longer-term shifts. Seasonal swings and one-off announcements grab attention, but lasting change usually comes from customer behavior, technology maturity and policy.`,
];

const GENERIC_CONTEXT = [
  ({ T }) => `${T} touches several moving parts at once: the people involved, the tools available and the constraints of time and resources. Seeing how these fit together is usually more helpful than any single tip.`,
];

const TAKEAWAY_HEADINGS = ['Key Takeaways', 'What Stands Out', 'The Main Points', 'Themes Worth Watching'];
const MARKET_TAKEAWAY_LEADS = ['A few themes stand out from the source research:', 'Several points stand out from the underlying analysis:', 'Here is what stands out most:'];
const GENERIC_TAKEAWAY_LEADS = ['A few points stand out:', 'Here is what matters most:'];

const MARKET_FILLERS = [
  'Demand is being shaped as much by changing user expectations as by technology itself.',
  'Regulation and industry standards continue to influence how quickly new options reach customers.',
  'Partnerships, acquisitions and product launches remain common ways for established players to stay relevant.',
  'Regional differences matter, so a single global view rarely tells the whole story.',
  'Supply chain resilience is a recurring theme in planning discussions.',
];

const GENERIC_FILLERS = [
  'Clear goals make it far easier to judge which options are worth the effort.',
  'Small, well-tested changes usually beat large, untested ones.',
  'The right choice depends heavily on context, so copying someone else\'s approach rarely works as is.',
  'Reviewing results regularly helps catch problems before they grow.',
];

const STAT_LINES = [
  ({ v, through, cagr }) => `On the growth side, the source research points to ${cagr ? 'a compound annual growth rate' : 'growth'} of about ${v}%${through}, which suggests demand is likely to keep building rather than level off.`,
  ({ v, through, cagr }) => `One figure worth keeping in mind is ${cagr ? 'annual growth' : 'growth'} of roughly ${v}%${through}, according to the underlying analysis.`,
  ({ v, through, cagr }) => `Projections in the underlying research put ${cagr ? 'annual growth' : 'growth'} at around ${v}%${through}, a useful signal for anyone planning capacity, hiring or product investment.`,
];

const IMPL_HEADINGS = ['Practical Implications', 'What This Means in Practice', 'Turning Insight Into Action', 'Why It Matters for Your Plans'];

const MARKET_IMPLICATIONS = [
  () => 'For buyers, the main lesson is to look past marketing claims and compare options on reliability, support and long-term running costs. Vendors that can point to real deployments and clear service commitments tend to be the safer choice.',
  () => 'For suppliers and manufacturers, the opportunity lies in solving specific customer problems rather than competing on features alone. Clear positioning, dependable delivery and responsive after-sales support often matter more than a long specification sheet.',
  ({ scope }) => `For strategy and planning teams, ${scope} rewards a regular review cycle. Tracking product launches, regulatory updates and partnership announcements every quarter makes it easier to spot change early instead of reacting late.`,
  () => 'For new entrants, focus beats breadth. Picking a well-defined customer segment or region, and serving it exceptionally well, is usually a more realistic path than trying to match established players everywhere at once.',
  () => 'For investors and advisors, the useful questions are about durability: which customer needs are long term, which advantages are hard to copy, and where consolidation could reshape the competitive field.',
  () => 'Operations teams should pay close attention to supply continuity and supplier diversity. Disruptions in one region can ripple quickly, so having alternatives lined up is a practical safeguard.',
];

const GENERIC_IMPLICATIONS = [
  () => 'Start with the outcome you want and work backwards. It is easier to evaluate advice when you know exactly what success should look like.',
  () => 'Be wary of one-size-fits-all recommendations. What works for a large organization may be overkill for a small team, and the reverse is just as true.',
  () => 'Give any change enough time to show results, and decide in advance how you will measure them.',
  () => 'Talk to people who have already done it. Their lessons often save more time than any guide.',
];

const MARKET_LINK_LINES = [
  (link) => `A more detailed breakdown of segments, regions and competitive activity is available in this ${link}.`,
  (link) => `Readers who want to go deeper can explore the complete ${link}, which lays out the segment and regional detail behind these trends.`,
  (link) => `For segment-level and regional detail, see the full ${link}.`,
  (link) => `If you want the full picture, including profiles of leading companies, the ${link} covers it in depth.`,
];

const GENERIC_LINK_LINES = [
  (link) => `The original piece goes into more detail: ${link}.`,
  (link) => `For the complete discussion, read ${link}.`,
  (link) => `You can find the full write-up here: ${link}.`,
];

const Q_HEADINGS = ['Questions Worth Asking', 'A Quick Checklist', 'Before You Decide'];

const MARKET_QUESTIONS = [
  ({ scope }) => `Which customer needs in ${scope} are growing fastest, and which are fading?`,
  () => 'How exposed are current suppliers or partners to regional disruptions?',
  () => 'What regulatory or standards changes could affect plans over the next few years?',
  () => 'Where are competitors investing, and where are they pulling back?',
  () => 'Which technologies are proven today, and which are still experimental?',
  () => 'How would a change in demand in one region affect the rest of the business?',
];

const GENERIC_QUESTIONS = [
  () => 'What does success look like for you, and how will you measure it?',
  () => 'Which constraints matter most: time, budget or skills?',
  () => 'What has already been tried, and what did it teach you?',
  () => 'Who else needs to be involved for this to work?',
];

const READ_HEADINGS = ['Further Reading', 'Sources and Further Reading', 'Where to Learn More'];

const MARKET_CLOSINGS = [
  ({ scope }) => `The bottom line: ${scope} is moving, but it is moving in understandable ways. Staying informed, asking the right questions and revisiting assumptions regularly will put you in a stronger position than chasing every headline.`,
  ({ scope }) => `In the end, clarity beats volume. A handful of well-chosen signals, reviewed regularly, will tell you more about ${scope} than any single forecast.`,
  ({ scope }) => `Whatever your role, the goal is the same: make decisions based on how ${scope} is actually changing, not on how it looked a few years ago.`,
];

const GENERIC_CLOSINGS = [
  () => 'The bottom line: there is rarely a single right answer, but there is almost always a better-informed one. Use the points above as a starting checklist and adapt them to your situation.',
  () => 'Whatever you decide, revisit it after a while. What worked last year is not guaranteed to work next year, and a short review keeps you on track.',
];

// Topic handling

export function softCase(phrase) {
  return String(phrase)
    .split(/\s+/)
    .map((w) => (/[A-Z].*[A-Z]/.test(w) || /\d/.test(w) ? w : w.toLowerCase()))
    .join(' ');
}

function unshout(label) {
  if (label !== label.toUpperCase()) return label;
  return label.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** "Pet Food Market Size, Share, Growth & Industry Analysis, 2024 to 2031" becomes "Pet Food Market". */
function cleanTopic(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  t = t.split(/\s+[|\u2013\u2014]\s+|\s+-\s+|\s*\|\s*|:\s+/)[0];
  t = t.split(/,|\s\(/)[0];
  const hits = [...t.matchAll(/\bmarket\b/gi)];
  if (hits.length) {
    const last = hits[hits.length - 1];
    t = t.slice(0, last.index + last[0].length);
  } else {
    t = t.replace(/\s+(report|analysis|overview|explained|insights)$/i, '');
  }
  return t
    .replace(/^global\s+/i, '')
    .replace(/\b(19|20)\d{2}\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,.;:&-]+|[\s,.;:&-]+$/g, '')
    .trim();
}

export function deriveTopic(source) {
  const candidates = [source.h1, source.title, slugToWords(source.url)].filter(Boolean);
  let topic = '';
  for (const candidate of candidates) {
    topic = cleanTopic(candidate);
    if (topic.length >= 3 && !/^market$/i.test(topic)) break;
  }
  if (topic.length < 3 || /^market$/i.test(topic)) topic = 'This Topic';
  const isMarket = /\smarket$/i.test(topic);
  const core = isMarket ? topic.replace(/\s+market$/i, '').trim() : topic;
  return { title: topic, core, coreLower: softCase(core), isMarket };
}

// Source sentence selection

function cleanSentences(text, { max = 1, minLen = 35, maxLen = 260 } = {}) {
  const out = [];
  for (const raw of splitSentences(text)) {
    const s = raw.trim();
    if (s.length < minLen || s.length > maxLen) continue;
    if (!/^["'(]?[A-Z0-9]/.test(s)) continue;
    if (!/[.!?]["')]?$/.test(s)) continue;
    if (!isCleanSentence(s) || SELF_REF.test(s)) continue;
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

const withStop = (text) => (/[.!?]["')]?$/.test(text) ? text : `${text}.`);

function takeawayBullets(source) {
  const bullets = [];
  for (const section of source.sections || []) {
    if (!section.heading || SKIP_HEADINGS.test(section.heading)) continue;
    const label = unshout(section.heading.replace(/^\s*\d+[.)]\s*/, '').replace(/[:.\s]+$/, '').trim()).replace(/\*/g, '');
    if (label.length < 4 || label.length > 70 || !isCleanSentence(label)) continue;
    let sentence = '';
    for (const text of [...section.paragraphs, ...section.bullets]) {
      const found = cleanSentences(withStop(text), { max: 1, maxLen: 240 });
      if (found.length) {
        sentence = found[0];
        break;
      }
    }
    if (!sentence) continue;
    bullets.push(`**${label}:** ${sentence}`);
    if (bullets.length >= 5) break;
  }
  if (bullets.length < 2) {
    outer: for (const section of source.sections || []) {
      for (const item of section.bullets) {
        const found = cleanSentences(withStop(item), { max: 1, minLen: 30, maxLen: 200 });
        if (found.length && !bullets.includes(found[0])) bullets.push(found[0]);
        if (bullets.length >= 4) break outer;
      }
    }
  }
  return bullets;
}

function makeTags(topic) {
  const words = topic.core
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !TAG_STOP.has(w));
  const tags = [];
  const joined = words.join('');
  if (joined.length >= 4 && joined.length <= 24) tags.push(joined);
  for (const w of words) if (tags.length < 3 && !tags.includes(w)) tags.push(w);
  if (topic.isMarket && tags.length < 4) tags.push('business');
  return tags.slice(0, 4);
}

/**
 * Builds one article variant.
 * Returns { title, markdown, html, description, tags, slug, anchorText, sourceUrl, wordCount, statUsed, contextUsed, violations }.
 */
export function composeArticle({ source, topic, context = {}, seedKey, includeStat = false, anchorOverride = '' }) {
  const rng = makeRng(seedKey || source.url);
  const market = topic.isMarket;
  const T = topic.core;
  const t = topic.coreLower;
  const scope = market ? `the ${t} market` : t;
  const vars = { T, t, scope, Scope: cap(scope) };

  const rawTitle = rng.pick(market ? MARKET_TITLES : GENERIC_TITLES)(T);
  const anchorText = sanitizeText(anchorOverride || (market ? rng.pick(MARKET_ANCHORS)(t) : T)).slice(0, 120);

  // 1. Intro, plus one clean sentence from the page's meta description when available
  const intro = [rng.pick(market ? MARKET_INTROS : GENERIC_INTROS)(vars)];
  const note = cleanSentences(source.description || '', { max: 1 })[0];
  if (note) intro.push(`${rng.pick(NOTE_LEADS)} ${note}`);

  // 2. Background (Wikipedia when relevant, otherwise a template paragraph)
  const wiki = context.wiki || null;
  let wikiQuote = '';
  if (wiki && wiki.extract) {
    const sentences = cleanSentences(wiki.extract, { max: 2, minLen: 25, maxLen: 240 });
    wikiQuote = sentences.join(' ');
    if (wikiQuote.length > 320) wikiQuote = sentences[0] || '';
  }
  const background = [`## ${rng.pick(CONTEXT_HEADINGS)}`];
  if (wikiQuote) {
    background.push(`${rng.pick(WIKI_LEADS)} ${mdLink(wiki.title, wiki.url)} ${rng.pick(WIKI_VERBS)}: "${wikiQuote}"`);
    background.push(market ? MARKET_WIKI_FOLLOW : GENERIC_WIKI_FOLLOW);
  } else {
    background.push(rng.pick(market ? MARKET_CONTEXT : GENERIC_CONTEXT)(vars));
  }

  // 3. Takeaways from the source page, plus the optional single growth figure
  const bullets = takeawayBullets(source);
  const fillers = rng.shuffle(market ? MARKET_FILLERS : GENERIC_FILLERS);
  while (bullets.length < 3 && fillers.length) bullets.push(fillers.shift());
  const takeaways = [
    `## ${rng.pick(TAKEAWAY_HEADINGS)}`,
    rng.pick(market ? MARKET_TAKEAWAY_LEADS : GENERIC_TAKEAWAY_LEADS),
    bullets.map((b) => `- ${b}`).join('\n'),
  ];
  const growth = source.growth;
  if (includeStat && growth && growth.value) {
    const through = growth.endYear ? ` through ${growth.endYear}` : '';
    takeaways.push(rng.pick(STAT_LINES)({ v: growth.value, through, cagr: growth.isCagr }));
  }

  // 4. Practical implications, with the source link placed naturally inside the prose
  const implications = [`## ${rng.pick(IMPL_HEADINGS)}`];
  for (const paragraph of rng.pickN(market ? MARKET_IMPLICATIONS : GENERIC_IMPLICATIONS, 2)) implications.push(paragraph(vars));
  implications.push(rng.pick(market ? MARKET_LINK_LINES : GENERIC_LINK_LINES)(mdLink(anchorText, source.url)));

  // 5. Questions for the reader
  const questionCount = rng.next() < 0.5 ? 3 : 4;
  const questions = [
    `## ${rng.pick(Q_HEADINGS)}`,
    rng
      .pickN(market ? MARKET_QUESTIONS : GENERIC_QUESTIONS, questionCount)
      .map((q) => `- ${q(vars)}`)
      .join('\n'),
  ];

  // 6. Closing and further reading
  const closing = [rng.pick(market ? MARKET_CLOSINGS : GENERIC_CLOSINGS)(vars)];
  const readingItems = (context.works || []).slice(0, 3).map((w) => `- ${mdLink(w.title, w.url)}${w.year ? ` (${w.year})` : ''}`);
  if (wiki && wiki.url && !wikiQuote) readingItems.push(`- ${mdLink(`Wikipedia: ${wiki.title}`, wiki.url)}`);
  const reading = readingItems.length ? [`## ${rng.pick(READ_HEADINGS)}`, readingItems.join('\n')] : [];

  const middle = rng.next() < 0.65 ? [background, takeaways] : [takeaways, background];
  const sections = [intro, ...middle, implications, questions, closing, reading].filter((s) => s.length);
  const rawMarkdown = `${sections.map((s) => s.join('\n\n')).join('\n\n')}\n`;

  // Strict sanitizer pass, then the final rule check
  const cleaned = sanitizeMarkdown(rawMarkdown, { maxPercent: includeStat ? 1 : 0 });
  const markdown = cleaned.markdown;
  const statUsed = cleaned.percentUsed > 0;
  const title = sanitizeTitle(rawTitle, `A Practical Look at ${T}`);
  const html = markdownToHtml(markdown);
  const firstSentence = splitSentences(sanitizeText(intro[0]))[0] || title;
  const description = firstSentence.length > 160 ? `${firstSentence.slice(0, 157).replace(/\s+\S*$/, '')}...` : firstSentence;
  const violations = findViolations({ title, markdown, html }, { maxPercent: statUsed ? 1 : 0 });
  const wordCount = markdown
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/[#*\[\]()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;
  const contextUsed = [wiki && (wikiQuote || wiki.url) ? 'wikipedia' : '', (context.works || []).length ? 'openalex' : ''].filter(Boolean);

  return {
    title,
    markdown,
    html,
    description,
    tags: makeTags(topic),
    slug: `${slugify(title, 60)}-${shortHash(seedKey || source.url, 5)}`,
    anchorText,
    sourceUrl: source.url,
    wordCount,
    statUsed,
    contextUsed,
    violations,
    removedSentences: cleaned.removed.length,
  };
}
