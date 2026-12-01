import { makeRng, shortHash, slugify, slugToWords, splitSentences } from './util.js';
import { findViolations, isCleanSentence, mdLink, sanitizeMarkdown, sanitizeText, sanitizeTitle } from './sanitize.js';
import { markdownToHtml } from './markdown.js';

// Deterministic, template-based article builder. No AI APIs.
// Source sentences are sorted into themes (overview, drivers, challenges, trends, segments, regions,
// competition, recent developments) using each section's heading and keywords. Template paragraphs fill
// any gaps, so every article has a full, reader-friendly structure of roughly 1,000 to 1,400 words.
// The same URL + platform always produces the same article; different platforms get different variants.

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const asText = (p, v) => (typeof p === 'function' ? p(v) : p);

function listJoin(items) {
  const list = items.filter(Boolean);
  if (list.length <= 1) return list.join('');
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  const sep = list.some((x) => / and |,/.test(x)) ? ', and ' : ' and ';
  return `${list.slice(0, -1).join(', ')}${sep}${list[list.length - 1]}`;
}

function sentenceList(prefix, names) {
  const text = `${prefix} ${listJoin(names)}`;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

// Filters for source text

const TAG_STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'of', 'in', 'on', 'to', 'by', 'at', 'or', 'its', 'vs', 'market', 'global', 'industry', 'based', 'how', 'what', 'why']);

const SKIP_HEADINGS = /^(faqs?\b|frequently asked|table of contents|contents$|related|report (scope|snapshot|coverage|details|attributes|highlights)|(key )?(market )?highlights|key strategic points|contact|about( us)?$|our (clients|team)|testimonials|why (choose|kings)|custom offerings|(research )?methodology|research process|how we (gather|collect|research)|reviewed by|written by|authored by|about the author|authors?$|key questions|share|tags?$|categories|comments?|leave a (reply|comment)|recent posts|popular|subscribe|newsletter|disclaimer|customi[sz]ation|quick links|informative links|headquarters|find us)/i;

const SELF_REF = /\b(this|the|our|present|following) (report|study|research report|section|page|document)\b|\b(we|our|ours)\b|\bclick\b|\bcontact\b|\bdownload\b|\brequest\b|\bsubscribe\b|https?:\/\//i;
const BIO_RE = /\b(seasoned|years of (experience|expertise)|holds an?|speciali[sz](es|ing) in|has (worked|led|advised|mentored)|renowned experience|his|her|career|mentor\w*)\b/i;
const METHOD_RE = /\b(estimates?|estimated|cross[- ]?verified|verif(y|ied)|validat(e|ed|ion)|primary (research|interviews)|secondary (research|sources)|triangulat\w*|data sources?|single[- ]source|research (approach|process|databases?))\b/i;
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const DEVELOPMENT_RE = new RegExp(`^(In|On) (early |mid-|late )?(${MONTHS})( \\d{1,2})?,? \\d{4},`);

const HEADING_CATEGORIES = [
  ['companies', /(key (companies|players|market players|manufacturers|vendors)|companies profiled|leading (companies|players)|list of (key )?(companies|players)|who are the (key|major|leading|prominent))/i],
  ['competition', /(competitive|competition|strategi)/i],
  ['development', /(recent development|developments|latest news|launch)/i],
  ['challenge', /(challenge|restrain|barrier|constraint|hamper|hinder|risk|limitation|obstacle)/i],
  ['trend', /(trend|technolog|innovation|smart|digital|opportunit|future|outlook|emerging)/i],
  ['driver', /(driver|driving|drive|growth factor|demand|boost|fuel)/i],
  ['segmentation', /(segment|leading|largest share|dominat|by type|by application|by product)/i],
  ['regional', /(region|geograph|north america|europe|asia|middle east|africa|latin america|south america|central america|country)/i],
  ['definition', /(definition|overview|introduction|snapshot|at a glance|what is|dynamics|analysis|summary|review)/i],
];

// Used to sort sentences from general sections (overview, analysis) into themes.
const KEYWORD_RULES = [
  ['challenge', /\b(challeng\w*|hamper\w*|restrain\w*|hinder\w*|imped\w*|barriers?|volatil\w*|concerns?)\b/i],
  ['trend', /\b(trends?|increasingly|shift(s|ing)? (toward|towards|to)|emerging|innovation\w*|integration of|digitali[sz]\w*|smart|automation|predictive)\b/i],
  ['driver', /\b(driv(e|es|ing|en)|fuel(s|ed|ing)?|boost(s|ed|ing)?|propel\w*|rising demand|increasing demand|growing demand|demand for)\b/i],
];

const REGIONS = [
  ['North America', /north america/i],
  ['Europe', /\beurope\b/i],
  ['Asia Pacific', /asia[- ]?pacific|\bapac\b/i],
  ['the Middle East and Africa', /middle east/i],
  ['South and Central America', /south (&|and) central america|central (&|and) south america/i],
  ['Latin America', /latin america/i],
  ['South America', /south america/i],
];

const COMPANY_NOISE = /(click|read more|view|download|request|sample|report|market|segment|region|analysis|overview|connect|subscribe)/i;

// Templates (keep them free of dashes, currency and percentages)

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
  ({ Scope }) => `${Scope} has been drawing steady attention from buyers, suppliers and analysts alike. The reasons go beyond headline numbers: shifting customer expectations, new technology and changing regulation are all reshaping how organizations approach it.`,
  ({ scope }) => `Anyone following ${scope} will have noticed how quickly the conversation is moving. Product choices, sourcing decisions and competitive positioning all look different than they did a few years ago.`,
  ({ scope }) => `For many teams, ${scope} is no longer a niche topic. It now influences purchasing plans, product roadmaps and partnership decisions across the value chain.`,
  ({ scope }) => `Keeping up with ${scope} can feel like a full-time job. New entrants, evolving standards and changing demand patterns all compete for attention.`,
  ({ scope }) => `There is no shortage of commentary about ${scope}, but much of it is hard to act on. This piece focuses on the forces that are actually moving the space and on what they mean for the people making decisions within it.`,
];

const MARKET_INTRO_FOLLOW = [
  ({ scope }) => `What makes ${scope} interesting to follow is how many different groups it touches. Manufacturers, distributors, end users and investors all feel its shifts, often at different times and for different reasons.`,
  () => 'Below, we look at what is driving demand, which obstacles keep coming up, how the market is segmented, where regional differences matter and who is competing, followed by practical takeaways and a short set of frequently asked questions.',
  ({ t }) => `The aim here is not to repeat headline forecasts but to explain the forces behind them. If you work with ${t} products or services, or are simply trying to understand the space, these are the themes that tend to shape real decisions.`,
];

const NOTE_LEADS = ['In brief:', 'The short version:', 'Put simply:'];

const UNDERSTAND_HEADINGS = [(v) => `Understanding the ${v.T} Market`, (v) => `The ${v.T} Market at a Glance`, () => 'Setting the Scene', (v) => `What Shapes the ${v.T} Market`];
const UNDERSTAND_PARAS = [
  ({ Scope }) => `${Scope} sits at the intersection of customer needs, technology choices and regulation. Each of these moves at its own pace, which is why the space can look stable one year and very different the next.`,
  ({ scope }) => `To make sense of ${scope}, it helps to separate short-term noise from longer-term shifts. Seasonal swings and one-off announcements grab attention, but lasting change usually comes from customer behavior, technology maturity and policy.`,
  ({ t }) => `Most activity in the ${t} space comes down to a few recurring questions: who is buying, what they need the products to do, and how suppliers can deliver reliably at scale.`,
];

const DRIVER_HEADINGS = ['What Is Driving Demand', 'Key Growth Drivers', 'Why Demand Keeps Building'];
const DRIVER_LEADS = ['The research points to a clear set of forces behind this.', 'Several factors are pushing the market forward.', 'Demand is not coming from a single source.'];
const DRIVER_PARAS = [
  'Beyond the headline drivers, buyers are paying closer attention to reliability, efficiency and running costs over the full life of a product. Solutions that reduce downtime or simplify maintenance tend to win long-term contracts.',
  'Investment cycles matter as well. When end users commit to new projects or major upgrades, suppliers with proven products and strong service networks are usually the first to benefit.',
  'Regulation and sustainability goals add another layer of demand, as organizations look for equipment and services that help them meet stricter standards without sacrificing performance.',
];

const CHALLENGE_HEADINGS = ['Challenges to Keep in Mind', 'What Could Slow Things Down', 'Obstacles Worth Watching'];
const CHALLENGE_LEADS = ['Growth is not without friction.', 'The picture also has its complications.', 'There are real headwinds to consider.'];
const CHALLENGE_PARAS = [
  'Cost pressure is a recurring theme. Raw material prices, energy costs and logistics can all squeeze margins, especially for smaller suppliers without long-term contracts.',
  'Skills and service capacity can also become bottlenecks. Advanced equipment only delivers its full value when it is installed, maintained and operated correctly.',
  'Regulatory change cuts both ways: it can open new opportunities, but compliance adds time and expense to product development and approvals.',
];

const TREND_HEADINGS = ['Trends Shaping the Market', 'Where Things Are Heading', 'Trends Worth Watching'];
const TREND_LEADS = ['A few trends stand out.', 'Several shifts are already visible.', 'Looking ahead, some patterns are hard to miss.'];
const TREND_PARAS = [
  'Digital monitoring and data-driven maintenance are becoming standard expectations rather than optional extras, helping operators spot problems before they turn into costly failures.',
  'Sustainability is moving from a marketing message to a purchasing requirement, with buyers asking harder questions about efficiency, materials and lifecycle impact.',
  'Partnerships, acquisitions and targeted product launches remain the main ways established players stay relevant, while newer entrants tend to focus on specialist niches.',
];

const STAT_LINES = [
  ({ v, through, cagr }) => `On the growth side, the source research points to ${cagr ? 'a compound annual growth rate' : 'growth'} of about ${v}%${through}, which suggests demand is likely to keep building rather than level off.`,
  ({ v, through, cagr }) => `One figure worth keeping in mind is ${cagr ? 'annual growth' : 'growth'} of roughly ${v}%${through}, according to the underlying analysis.`,
  ({ v, through, cagr }) => `Projections in the underlying research put ${cagr ? 'annual growth' : 'growth'} at around ${v}%${through}, a useful signal for anyone planning capacity, hiring or product investment.`,
];

const SEGMENT_HEADINGS = ['How the Market Is Segmented', 'Key Segments to Understand', 'Breaking Down the Market'];
const SEGMENT_LEAD = ({ scope }) => `Looking at ${scope} by segment helps explain why the same headline trend can play out very differently from one buyer to the next. The research breaks it down as follows:`;
const SEGMENT_FOLLOW = [
  'Each segment has its own buying cycle, performance requirements and competitive dynamics, so a strategy that works well in one can fall flat in another.',
  'Watching how demand shifts between these segments is often more revealing than tracking the market as a whole.',
];
const SEGMENT_FALLBACK = ({ scope }) => `Not every part of ${scope} moves at the same speed. Product type, application and end user all shape demand, so it pays to look beneath the overall picture before drawing conclusions.`;

const REGION_HEADINGS = ['The Regional Picture', 'Regional Differences That Matter', 'A Look Across Regions'];
const REGION_PARAS = [
  'Mature regions tend to focus on upgrades, efficiency and replacing aging equipment, while faster-growing economies are often driven by new capacity and infrastructure investment.',
  'Regulation, local manufacturing capacity and the pace of infrastructure spending vary widely between regions, which is why a single global view rarely tells the whole story.',
  'For suppliers, that usually means adapting products, pricing models and service networks region by region rather than relying on one approach everywhere.',
];

const COMPETITION_HEADINGS = ['The Competitive Landscape', 'Who Is Competing', 'Key Players and Competition'];
const COMPETITION_PARAS = [
  'Competition tends to center on product performance, reliability, service coverage and the ability to customize solutions for demanding applications.',
  'Established players lean on scale and long customer relationships, while smaller firms often compete by specializing in a niche or offering faster, more flexible service.',
];

const DEV_HEADINGS = ['Recent Developments', 'Recent Moves in the Industry'];
const DEV_LEADS = ['A few recent moves show where the industry is heading:', 'Recent announcements give a sense of the direction of travel:'];

const IMPL_HEADINGS = ['Practical Implications', 'What This Means in Practice', 'Turning Insight Into Action', 'Why It Matters for Your Plans'];
const MARKET_IMPLICATIONS = [
  () => 'For buyers, the main lesson is to look past marketing claims and compare options on reliability, support and long-term running costs. Vendors that can point to real deployments and clear service commitments tend to be the safer choice.',
  () => 'For suppliers and manufacturers, the opportunity lies in solving specific customer problems rather than competing on features alone. Clear positioning, dependable delivery and responsive after-sales support often matter more than a long specification sheet.',
  ({ scope }) => `For strategy and planning teams, ${scope} rewards a regular review cycle. Tracking product launches, regulatory updates and partnership announcements every quarter makes it easier to spot change early instead of reacting late.`,
  () => 'For new entrants, focus beats breadth. Picking a well-defined customer segment or region, and serving it exceptionally well, is usually a more realistic path than trying to match established players everywhere at once.',
  () => 'For investors and advisors, the useful questions are about durability: which customer needs are long term, which advantages are hard to copy, and where consolidation could reshape the competitive field.',
  () => 'Operations teams should pay close attention to supply continuity and supplier diversity. Disruptions in one region can ripple quickly, so having alternatives lined up is a practical safeguard.',
];
const MARKET_LINK_LINES = [
  (link) => `A more detailed breakdown of segments, regions and competitive activity is available in this ${link}.`,
  (link) => `Readers who want to go deeper can explore the complete ${link}, which lays out the segment and regional detail behind these trends.`,
  (link) => `For segment-level and regional detail, see the full ${link}.`,
  (link) => `If you want the full picture, including profiles of leading companies, the ${link} covers it in depth.`,
];

const FAQ_HEADINGS = ['Frequently Asked Questions', 'Quick Answers', 'Common Questions'];
const FAQ_DRIVER_ANSWERS = [
  'Demand is supported by ongoing investment, rising expectations for efficiency and reliability, and the need to replace or upgrade existing equipment.',
  'Investment in new capacity, the push for more efficient and reliable solutions, and stricter standards are the forces that come up most often.',
];
const FAQ_CHALLENGE_ANSWERS = [
  'Cost pressure, supply chain risk and changing regulation are the hurdles that come up most often.',
  'Rising input costs, demanding operating conditions and the need for skilled service teams are the main obstacles.',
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

const MARKET_CLOSINGS = [
  ({ scope }) => `The bottom line: ${scope} is moving, but it is moving in understandable ways. Staying informed, asking the right questions and revisiting assumptions regularly will put you in a stronger position than chasing every headline.`,
  ({ scope }) => `In the end, clarity beats volume. A handful of well-chosen signals, reviewed regularly, will tell you more about ${scope} than any single forecast.`,
  ({ scope }) => `Whatever your role, the goal is the same: make decisions based on how ${scope} is actually changing, not on how it looked a few years ago.`,
];

const READ_HEADINGS = ['Further Reading', 'Sources and Further Reading', 'Where to Learn More'];

// Generic (non market report) pages

const GENERIC_INTROS = [
  ({ T }) => `${T} comes up often in planning conversations, yet clear and practical explanations are surprisingly hard to find. This article pulls the key ideas together in plain language so you can decide what matters for your own situation.`,
  ({ t }) => `If you have been reading about ${t}, you have probably noticed that advice varies widely. Below is a structured summary of the main points, with a focus on what you can actually use.`,
  ({ t }) => `This piece offers a reader-friendly look at ${t}: what it involves, why it matters now, and which questions are worth asking before you act.`,
];
const CONTEXT_HEADINGS = ['Some Useful Background', 'Setting the Scene', 'The Bigger Picture', 'Background in Brief'];
const GENERIC_CONTEXT = [
  ({ T }) => `${T} touches several moving parts at once: the people involved, the tools available and the constraints of time and resources. Seeing how these fit together is usually more helpful than any single tip.`,
];
const TAKEAWAY_HEADINGS = ['Key Takeaways', 'What Stands Out', 'The Main Points', 'Themes Worth Watching'];
const GENERIC_TAKEAWAY_LEADS = ['A few points stand out:', 'Here is what matters most:'];
const GENERIC_FILLERS = [
  'Clear goals make it far easier to judge which options are worth the effort.',
  'Small, well-tested changes usually beat large, untested ones.',
  "The right choice depends heavily on context, so copying someone else's approach rarely works as is.",
  'Reviewing results regularly helps catch problems before they grow.',
];
const GENERIC_IMPLICATIONS = [
  () => 'Start with the outcome you want and work backwards. It is easier to evaluate advice when you know exactly what success should look like.',
  () => 'Be wary of one-size-fits-all recommendations. What works for a large organization may be overkill for a small team, and the reverse is just as true.',
  () => 'Give any change enough time to show results, and decide in advance how you will measure them.',
  () => 'Talk to people who have already done it. Their lessons often save more time than any guide.',
];
const GENERIC_LINK_LINES = [
  (link) => `The original piece goes into more detail: ${link}.`,
  (link) => `For the complete discussion, read ${link}.`,
  (link) => `You can find the full write-up here: ${link}.`,
];
const GENERIC_QUESTIONS = [
  () => 'What does success look like for you, and how will you measure it?',
  () => 'Which constraints matter most: time, budget or skills?',
  () => 'What has already been tried, and what did it teach you?',
  () => 'Who else needs to be involved for this to work?',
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

/** "Pet Food Market Size, Share, Growth & Industry Analysis, 2024 to 2031" becomes "Pet Food Market". */
function cleanTopic(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  t = t.split(/\s+[|\u2013\u2014]\s+|\s+-\s+|\s*\|\s*|:\s+/)[0];
  t = t.split(/,|\s\(|\s\[/)[0];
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

// Source analysis

function isListy(s) {
  const commas = (s.match(/,/g) || []).length;
  const words = s.split(/\s+/).length;
  return /\s:\s|\s:$/.test(s) || (commas >= 4 && words / (commas + 1) < 3.5);
}

function cleanSentences(text, { max = 1, minLen = 35, maxLen = 260 } = {}) {
  const out = [];
  for (const raw of splitSentences(text)) {
    const s = raw.trim();
    if (s.length < minLen || s.length > maxLen) continue;
    if (!/^["'(]?[A-Z0-9]/.test(s) || !/[.!]["')]?$/.test(s)) continue;
    if (!isCleanSentence(s) || SELF_REF.test(s) || BIO_RE.test(s) || METHOD_RE.test(s) || isListy(s)) continue;
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

const withStop = (text) => (/[.!?]["')]?$/.test(text) ? text : `${text}.`);

function stripTopic(heading, topic) {
  let h = String(heading || '');
  for (const phrase of [topic.title, topic.core]) {
    if (phrase && phrase.length > 3) h = h.replace(new RegExp(escapeRe(phrase), 'ig'), ' ');
  }
  return h.replace(/\s+/g, ' ').replace(/^[\s,:;-]+|[\s,:;-]+$/g, '').trim();
}

function categorizeHeading(heading) {
  if (!heading) return 'other';
  const found = HEADING_CATEGORIES.find(([, re]) => re.test(heading));
  return found ? found[0] : 'other';
}

function companyNames(section) {
  const out = [];
  for (const raw of [...(section.items || []), ...(section.bullets || [])]) {
    const name = String(raw).replace(/\s*\([^)]*\)\s*$/, '').replace(/[;:,]+$/, '').trim();
    if (name.length < 3 || name.length > 60 || !/^[A-Z0-9]/.test(name) || name.includes(':')) continue;
    if (COMPANY_NOISE.test(name) || name.split(/\s+/).length > 7) continue;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** "By Pump Type (Centrifugal Pumps, Positive Displacement Pumps, Others)" becomes { label, values }. */
function parseSegments(source) {
  const text = `${source.subtitle || ''} ${source.h1 || ''} ${source.title || ''}`;
  const out = [];
  const seen = new Set();
  const re = /\bBy\s+([A-Z][A-Za-z&/ -]{1,40}?)\s*\(([^()]{3,300})\)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const label = m[1].trim();
    if (/region|geograph|country/i.test(label) || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    const values = m[2]
      .split(/,\s*|\s+and\s+/)
      .map((s) => s.replace(/^and\s+/i, '').trim())
      .filter((s) => s.length >= 2 && s.length <= 50 && !/^others?$/i.test(s))
      .slice(0, 6);
    if (values.length) out.push({ label, values });
    if (out.length >= 4) break;
  }
  return out;
}

function detectRegions(source) {
  const text = [
    source.subtitle,
    source.h1,
    source.title,
    ...(source.sections || []).flatMap((s) => [s.heading, ...s.paragraphs, ...s.bullets, ...(s.items || [])]),
  ].join(' ');
  const found = REGIONS.filter(([, re]) => re.test(text)).map(([name]) => name);
  return found.filter((name) => !(name === 'South America' && found.includes('South and Central America')));
}

function analyzeSource(source, topic) {
  const buckets = { definition: [], driver: [], challenge: [], trend: [], segmentation: [], regional: [], competition: [], development: [], other: [] };
  const companies = [];
  const seen = new Set();
  const add = (bucket, s) => {
    const key = s.slice(0, 60).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    buckets[bucket].push(s);
  };

  for (const section of source.sections || []) {
    const heading = stripTopic(section.heading || '', topic);
    if (section.heading && SKIP_HEADINGS.test(heading)) continue;
    const category = categorizeHeading(heading);
    if (category === 'companies') {
      companies.push(...companyNames(section));
      continue;
    }
    for (const text of [...section.paragraphs, ...section.bullets]) {
      for (const s of cleanSentences(withStop(text), { max: 6, maxLen: 340 })) {
        if (DEVELOPMENT_RE.test(s)) add('development', s);
        else if (s.length <= 260) add(buckets[category] ? category : 'other', s);
      }
    }
  }

  // Overview overflow and unlabeled sentences are sorted into themes by keyword.
  const pool = [...buckets.definition.slice(2), ...buckets.other];
  buckets.definition = buckets.definition.slice(0, 2);
  buckets.other = [];
  for (const s of pool) {
    const rule = KEYWORD_RULES.find(([name, re]) => re.test(s) && buckets[name].length < 3);
    if (rule) buckets[rule[0]].push(s);
    else buckets.other.push(s);
  }

  buckets.regional = buckets.regional
    .filter((s) => !/segmented into/i.test(s))
    .sort((a, b) => Number(/^In [A-Z]/.test(b)) - Number(/^In [A-Z]/.test(a)));

  return { ...buckets, companies: [...new Set(companies)].slice(0, 6), segments: parseSegments(source), regions: detectRegions(source) };
}

// Section builders

function themedSection(rng, v, { headings, leads, paras, sentences }) {
  const out = [`## ${rng.pick(headings)}`];
  const picked = sentences.slice(0, 2);
  if (picked.length) out.push(`${rng.pick(leads)} ${picked.join(' ')}`);
  rng.pickN(paras, picked.length ? 1 : 2).forEach((p) => out.push(asText(p, v)));
  return out;
}

function faqLines(rng, v, info) {
  const qa = [];
  qa.push(`**What is driving demand in ${v.scope}?** ${info.driver[2] || rng.pick(FAQ_DRIVER_ANSWERS)}`);
  if (info.segments.length) {
    const parts = info.segments.map((s) => `${s.label.toLowerCase()} (${s.values.slice(0, 3).join(', ')})`);
    qa.push(`**How is ${v.scope} segmented?** The research looks at it by ${listJoin(parts)}.`);
  }
  if (info.regions.length >= 2) qa.push(`**Which regions does the analysis cover?** It covers ${listJoin(info.regions)}, with attention to how conditions differ between them.`);
  if (info.companies.length >= 2) qa.push(`**Who are the key players?** ${sentenceList('Companies frequently profiled include', info.companies.slice(0, 4))}`);
  qa.push(`**What are the main challenges?** ${info.challenge[2] || rng.pick(FAQ_CHALLENGE_ANSWERS)}`);
  if (qa.length < 4) qa.push(`**Who should follow ${v.scope} closely?** Manufacturers, suppliers, distributors, investors and large end users all have a stake in how it develops.`);
  return qa;
}

function statLine(rng, source) {
  const g = source.growth;
  if (!g || !g.value) return '';
  const through = g.endYear ? ` through ${g.endYear}` : '';
  return rng.pick(STAT_LINES)({ v: g.value, through, cagr: g.isCagr });
}

function marketSections(rng, v, info, source, link, includeStat) {
  const sections = [];

  const intro = [rng.pick(MARKET_INTROS)(v), rng.pick(MARKET_INTRO_FOLLOW)(v)];
  const note = cleanSentences(source.description || '', { max: 1 })[0];
  if (note) intro.push(`${rng.pick(NOTE_LEADS)} ${note}`);
  sections.push(intro);

  const understanding = [`## ${rng.pick(UNDERSTAND_HEADINGS)(v)}`];
  if (info.definition.length) understanding.push(info.definition.join(' '));
  rng.pickN(UNDERSTAND_PARAS, info.definition.length ? 1 : 2).forEach((p) => understanding.push(p(v)));
  sections.push(understanding);

  const drivers = themedSection(rng, v, { headings: DRIVER_HEADINGS, leads: DRIVER_LEADS, paras: DRIVER_PARAS, sentences: info.driver });
  if (includeStat) {
    const stat = statLine(rng, source);
    if (stat) drivers.push(stat);
  }
  sections.push(drivers);
  sections.push(themedSection(rng, v, { headings: CHALLENGE_HEADINGS, leads: CHALLENGE_LEADS, paras: CHALLENGE_PARAS, sentences: info.challenge }));
  sections.push(themedSection(rng, v, { headings: TREND_HEADINGS, leads: TREND_LEADS, paras: TREND_PARAS, sentences: info.trend }));

  const segments = [`## ${rng.pick(SEGMENT_HEADINGS)}`];
  if (info.segments.length) {
    segments.push(SEGMENT_LEAD(v));
    segments.push(info.segments.map((s) => `- **By ${s.label}:** ${listJoin(s.values)}`).join('\n'));
    if (info.segmentation.length) segments.push(info.segmentation.slice(0, 2).join(' '));
    segments.push(rng.pick(SEGMENT_FOLLOW));
  } else {
    segments.push(SEGMENT_FALLBACK(v));
    if (info.segmentation.length) segments.push(info.segmentation.slice(0, 2).join(' '));
  }
  sections.push(segments);

  const regions = [`## ${rng.pick(REGION_HEADINGS)}`];
  const regionalSentences = info.regional.slice(0, 3);
  const coverage = info.regions.length >= 2 ? `The analysis covers ${listJoin(info.regions)}.` : '';
  if (coverage || regionalSentences.length) regions.push([coverage, ...regionalSentences].filter(Boolean).join(' '));
  rng.pickN(REGION_PARAS, regionalSentences.length ? 1 : 2).forEach((p) => regions.push(p));
  sections.push(regions);

  const competition = [`## ${rng.pick(COMPETITION_HEADINGS)}`];
  if (info.competition.length) competition.push(info.competition.slice(0, 2).join(' '));
  if (info.companies.length >= 2) competition.push(sentenceList('Companies frequently profiled in this space include', info.companies.slice(0, 5)));
  rng.pickN(COMPETITION_PARAS, info.competition.length ? 1 : 2).forEach((p) => competition.push(p));
  sections.push(competition);

  if (info.development.length) {
    sections.push([`## ${rng.pick(DEV_HEADINGS)}`, rng.pick(DEV_LEADS), info.development.slice(0, 3).map((s) => `- ${s}`).join('\n')]);
  }

  const implications = [`## ${rng.pick(IMPL_HEADINGS)}`];
  rng.pickN(MARKET_IMPLICATIONS, 3).forEach((p) => implications.push(p(v)));
  implications.push(rng.pick(MARKET_LINK_LINES)(link));
  sections.push(implications);

  sections.push([`## ${rng.pick(FAQ_HEADINGS)}`, ...faqLines(rng, v, info)]);
  sections.push([`## ${rng.pick(Q_HEADINGS)}`, rng.pickN(MARKET_QUESTIONS, 3).map((q) => `- ${q(v)}`).join('\n')]);
  sections.push([rng.pick(MARKET_CLOSINGS)(v)]);
  return sections;
}

function genericSections(rng, v, info, source, link, includeStat) {
  const intro = [rng.pick(GENERIC_INTROS)(v)];
  const note = cleanSentences(source.description || '', { max: 1 })[0];
  if (note) intro.push(`${rng.pick(NOTE_LEADS)} ${note}`);

  const background = [`## ${rng.pick(CONTEXT_HEADINGS)}`, rng.pick(GENERIC_CONTEXT)(v)];
  if (info.definition.length) background.push(info.definition.join(' '));

  const points = [...info.driver, ...info.trend, ...info.challenge, ...info.other, ...info.competition, ...info.regional].slice(0, 5);
  const fillers = rng.shuffle(GENERIC_FILLERS);
  while (points.length < 3 && fillers.length) points.push(fillers.shift());
  const takeaways = [`## ${rng.pick(TAKEAWAY_HEADINGS)}`, rng.pick(GENERIC_TAKEAWAY_LEADS), points.map((p) => `- ${p}`).join('\n')];
  if (includeStat) {
    const stat = statLine(rng, source);
    if (stat) takeaways.push(stat);
  }

  const implications = [`## ${rng.pick(IMPL_HEADINGS)}`, ...rng.pickN(GENERIC_IMPLICATIONS, 3).map((p) => p(v)), rng.pick(GENERIC_LINK_LINES)(link)];
  const questions = [`## ${rng.pick(Q_HEADINGS)}`, rng.pickN(GENERIC_QUESTIONS, 3).map((q) => `- ${q(v)}`).join('\n')];
  const closing = [rng.pick(GENERIC_CLOSINGS)(v)];
  return [intro, background, takeaways, implications, questions, closing];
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
  const v = { T, t, scope, Scope: cap(scope) };

  const rawTitle = rng.pick(market ? MARKET_TITLES : GENERIC_TITLES)(T);
  const anchorText = sanitizeText(anchorOverride || (market ? rng.pick(MARKET_ANCHORS)(t) : T)).slice(0, 120);
  const link = mdLink(anchorText, source.url);
  const info = analyzeSource(source, topic);

  const sections = market ? marketSections(rng, v, info, source, link, includeStat) : genericSections(rng, v, info, source, link, includeStat);

  const readingItems = (context.works || []).slice(0, 3).map((w) => `- ${mdLink(w.title, w.url)}${w.year ? ` (${w.year})` : ''}`);
  if (context.wiki && context.wiki.url) readingItems.push(`- ${mdLink(`Wikipedia: ${context.wiki.title}`, context.wiki.url)}`);
  if (readingItems.length) sections.push([`## ${rng.pick(READ_HEADINGS)}`, readingItems.join('\n')]);

  const rawMarkdown = `${sections.filter((s) => s.length).map((s) => s.join('\n\n')).join('\n\n')}\n`;

  // Strict sanitizer pass, then the final rule check
  const cleaned = sanitizeMarkdown(rawMarkdown, { maxPercent: includeStat ? 1 : 0 });
  const markdown = cleaned.markdown;
  const statUsed = cleaned.percentUsed > 0;
  const title = sanitizeTitle(rawTitle, `A Practical Look at ${T}`);
  const html = markdownToHtml(markdown);
  const firstSentence = splitSentences(sanitizeText(asText(sections[0][0], v)))[0] || title;
  const description = firstSentence.length > 160 ? `${firstSentence.slice(0, 157).replace(/\s+\S*$/, '')}...` : firstSentence;
  const violations = findViolations({ title, markdown, html }, { maxPercent: statUsed ? 1 : 0 });
  const wordCount = markdown
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/[#*\[\]()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;
  const contextUsed = [(context.works || []).length ? 'openalex' : '', context.wiki && context.wiki.url ? 'wikipedia' : ''].filter(Boolean);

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
