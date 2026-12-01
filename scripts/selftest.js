// Offline check of the article builder, the strict sanitizer and the prospect finder helpers.
// No network, no credentials. Run with:  npm run selftest   (or: node scripts/selftest.js)

import { composeArticle, deriveTopic } from '../lib/builder.js';
import { findViolations, sanitizeMarkdown } from '../lib/sanitize.js';
import { markdownToHtml } from '../lib/markdown.js';
import { classifyProspect, composeOutreach, findEmails, isExcludedHost, pickEmail, scoreProspect } from '../lib/prospects.js';

let failures = 0;
function check(label, condition) {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}`);
  if (!condition) failures++;
}

// A report page shaped like kingsresearch.com, with deliberate problems: currency figures, extra
// percentages, em dashes, double hyphens, a methodology box, an author bio and a country list.
// (Real report pages have more sections, so real articles come out longer than this sample.)
const source = {
  url: 'https://www.example.com/pet-food-market-1234',
  title: 'Pet Food Market Size, Share & Outlook [2031]',
  h1: 'Pet Food Market',
  subtitle: 'Pet Food Market Size, Share, Growth & Industry Analysis, By Product (Dry Food, Wet Food, Treats, Others), By Distribution Channel (Supermarkets, Online, Specialty Stores), and Regional Analysis, 2024\u20132031',
  description: 'Pet food market size was valued at USD 112.4 billion in 2023 and is projected to grow at a CAGR of 6.2% through 2031.',
  sections: [
    {
      heading: 'Pet Food Market Overview',
      paragraphs: [
        'According to Kings Research, the global pet food market size was USD 112.4 billion in 2023.',
        'Rising pet ownership \u2014 especially among younger households \u2014 is lifting demand for premium nutrition. Owners increasingly treat pets as family members and look for natural ingredients.',
      ],
      bullets: ['In March 2025, Example Foods Inc. launched a new line of grain-free kibble for senior dogs across European markets.'],
      items: [],
    },
    { heading: 'Key Market Highlights', paragraphs: [], bullets: ['North America held the largest share of 38.20% in 2023.'], items: [] },
    {
      heading: 'How is premiumization driving pet food market growth?',
      paragraphs: ['Premiumization is a key factor fueling market expansion. Shoppers are trading up to products with clear sourcing, functional benefits and specialized diets.'],
      bullets: [],
      items: [],
    },
    {
      heading: 'How do volatile ingredient costs restrain the pet food market?',
      paragraphs: ['Volatile ingredient costs put pressure on manufacturers -- particularly smaller brands. Revenue of $4 million was lost.'],
      bullets: [],
      items: [],
    },
    {
      heading: 'How are digital channels creating opportunities in the pet food market?',
      paragraphs: ['Online subscriptions are a key trend reshaping how owners buy pet food. Brands are using data from repeat orders to personalize recommendations.'],
      bullets: [],
      items: [],
    },
    { heading: 'Market Segmentation', paragraphs: ['Europe: France, UK, Spain, Germany, Italy, Russia, and Rest of Europe'], bullets: [], items: [] },
    {
      heading: 'Regional Analysis',
      paragraphs: [
        'North America held the largest share of 38.20% in 2023.',
        'In Europe, stricter labeling rules and a focus on sustainable packaging are shaping product development.',
        'In Asia Pacific, rising incomes and urban pet ownership are opening new opportunities for premium brands.',
      ],
      bullets: [],
      items: [],
    },
    {
      heading: 'Competitive Landscape',
      paragraphs: ['Companies operating in the pet food industry are investing in research to improve nutrition, palatability and shelf life.'],
      bullets: [],
      items: [],
    },
    {
      heading: 'Who are the key players operating in the global pet food market?',
      paragraphs: [],
      bullets: [],
      items: ['Mars, Incorporated', 'Nestl\u00e9 Purina PetCare', "Colgate-Palmolive Company (Hill's Pet Nutrition)", 'General Mills Inc.', 'J.M. Smucker Co.'],
    },
    {
      heading: 'How We Gather This Information',
      paragraphs: ['Our methodology triangulates insights from multiple independent and publicly available research databases. All estimates are cross-verified; no single-source data is presented without validation.'],
      bullets: [],
      items: [],
    },
    {
      heading: 'Reviewed By',
      paragraphs: ['Habi is a seasoned research and consulting leader with renowned experience in guiding clients on strategic growth and transformation initiatives.'],
      bullets: [],
      items: [],
    },
  ],
  growth: { value: '6.2', isCagr: true, endYear: '2031' },
};

const context = { wiki: null, works: [{ title: 'Consumer attitudes toward pet food \u2014 a review', year: 2025, url: 'https://doi.org/10.1000/xyz(1)' }] };

// 1. Topic extraction
const topic = deriveTopic(source);
check(`topic derived as "${topic.title}" (core "${topic.core}")`, topic.title === 'Pet Food Market' && topic.isMarket);

// 2. Sanitizer unit checks
const unit = sanitizeMarkdown(
  'Prices rose \u2014 sharply in 2024\u20132025. The market was valued at USD 5.2 billion. Growth hit 5% this year. Another 7% figure appears here. Old style -- dash.\n',
  { maxPercent: 1 },
);
check('drops sentences with currency or valuation figures', !/billion|USD/.test(unit.markdown));
check('keeps at most one percentage figure', (unit.markdown.match(/%/g) || []).length === 1);
check('removes em and en dashes', !/[\u2013\u2014]/.test(unit.markdown));
check('removes double hyphens', !/--/.test(unit.markdown));
check('turns number ranges into "to"', /2024 to 2025/.test(unit.markdown));
check('maxPercent 0 removes every percentage', !/%/.test(sanitizeMarkdown('Growth hit 5% this year.\n', { maxPercent: 0 }).markdown));
check('markdown to html renders links', /<a href="https:\/\/x\.com">y<\/a>/.test(markdownToHtml('See [y](https://x.com).')));

// 3. Full articles for several platforms, with and without the growth stat
let sample = null;
for (const platform of ['devto', 'github', 'blogger', 'wordpress', 'tumblr']) {
  for (const includeStat of [true, false]) {
    const article = composeArticle({ source, topic, context, seedKey: `${source.url}|${platform}`, includeStat });
    const issues = findViolations(article, { maxPercent: includeStat ? 1 : 0 });
    const tag = `${platform}, stat ${includeStat ? 'on ' : 'off'}`;
    check(`${tag}: "${article.title}" (${article.wordCount} words) passes all content rules${issues.length ? ': ' + issues.join('; ') : ''}`, issues.length === 0);
    check(`${tag}: at least 700 words`, article.wordCount >= 700);
    check(`${tag}: links to the source URL once`, article.markdown.split(source.url).length - 1 === 1);
    check(`${tag}: growth stat ${includeStat ? 'present' : 'absent'}`, article.statUsed === includeStat);
    if (!sample && includeStat) sample = article;
  }
}

// 4. Structure and filtering
const md = sample.markdown;
check('no Wikipedia quote', !/wikipedia/i.test(md));
check('skips methodology, author bio and country lists', !/triangulat|cross-verified|seasoned|France, UK/i.test(md));
check('lists segments from the report subtitle', md.includes('**By Product:** Dry Food, Wet Food and Treats') && md.includes('**By Distribution Channel:**'));
check('uses the driver, challenge and trend sections', md.includes('Premiumization is a key factor') && md.includes('Volatile ingredient costs') && md.includes('Online subscriptions'));
check('uses region-specific sentences', md.includes('In Europe, stricter labeling rules'));
check('names key players', md.includes('Mars, Incorporated') && md.includes('General Mills Inc.'));
check('includes recent developments', md.includes('In March 2025, Example Foods Inc.'));
check('includes an FAQ', md.includes('**What is driving demand in the pet food market?**'));

// 5. Determinism: same input, same output
const a1 = composeArticle({ source, topic, context, seedKey: `${source.url}|devto`, includeStat: true });
const a2 = composeArticle({ source, topic, context, seedKey: `${source.url}|devto`, includeStat: true });
check('same URL and platform always produce the same article', a1.markdown === a2.markdown && a1.title === a2.title);

// 6. Prospect finder helpers
check('classifies a write-for-us page as a guest post', classifyProspect({ url: 'https://fitblog.com/write-for-us', title: 'Write for Us', snippet: '' }) === 'guest_post');
check('classifies a contributor guidelines page as a guest post', classifyProspect({ url: 'https://energynews.org/contribute', title: 'Contributor Guidelines', snippet: '' }) === 'guest_post');
check('classifies a resources page (kept only if PROSPECT_TYPES allows it)', classifyProspect({ url: 'https://fitblog.org/resources', title: 'Fitness Resources', snippet: '' }) === 'resource_page');
check('classifies a blog post (kept only if PROSPECT_TYPES allows it)', classifyProspect({ url: 'https://fitnews.com/blog/apps', title: 'Top apps this year', snippet: '' }) === 'blog');

const educationHosts = ['cs.stanford.edu', 'ox.ac.uk', 'example.edu.au', 'abcuniversity.com', 'cityschool.org', 'learnacademy.net', 'k12.ca.us'];
check(`skips education domains (${educationHosts.join(', ')})`, educationHosts.every((h) => isExcludedHost(h)));
check('keeps normal business sites', !isExcludedHost('fitblog.com') && !isExcludedHost('energynews.org') && !isExcludedHost('pumpsandsystems.com'));
check('skips competitors and the source site', isExcludedHost('grandviewresearch.com') && isExcludedHost('www.example.com'.replace(/^www\./, ''), 'example.com'));

const cfKey = 0x2a;
const cfHex = cfKey.toString(16).padStart(2, '0') + [...'editor@fitblog.com'].map((ch) => (ch.charCodeAt(0) ^ cfKey).toString(16).padStart(2, '0')).join('');
const emails = findEmails(`<a href="mailto:info@fitblog.com">Mail</a> <img src="logo@2x.png"> user@example.com <a href="/cdn-cgi/l/email-protection#${cfHex}">x</a> jane [at] gmail [dot] com`);
check(`finds mailto and Cloudflare-protected emails (${emails.join(', ')})`, emails.includes('info@fitblog.com') && emails.includes('editor@fitblog.com'));
check('ignores image names and example addresses', !emails.some((e) => /2x\.png|example\.com/.test(e)));
check('prefers editor@ on the prospect domain', pickEmail(['jane@gmail.com', 'info@fitblog.com', 'editor@fitblog.com'], 'fitblog.com') === 'editor@fitblog.com');
check('never picks an education email address', pickEmail(['admissions@state.edu'], 'fitblog.com') === '');

const scored = scoreProspect({ host: 'fitblog.com', url: 'https://fitblog.com/write-for-us', title: 'Write for us: pet food writers wanted', snippet: 'pet food', type: 'guest_post', email: 'editor@fitblog.com', contactPage: 'https://fitblog.com/write-for-us' }, ['pet', 'food']);
check(`scores a strong guest post prospect highly (${scored})`, scored >= 80 && scored <= 100);

const reportUrl = 'https://www.example.com/pet-food-market-1234';
let sampleMail = null;
for (const type of ['guest_post', 'resource_page', 'directory', 'blog', 'industry_site']) {
  const mail = composeOutreach({ type, siteName: 'FitBlog', pageTitle: 'Best Pet Food Brands \u2014 2026 Guide', topic, reportUrl, sourceDomain: 'example.com', to: 'editor@fitblog.com', seed: `x|${type}` });
  const issues = findViolations({ title: mail.subject, markdown: mail.body, html: '' }, { maxPercent: 0 });
  check(`${type} email "${mail.subject}" follows the content rules${issues.length ? ': ' + issues.join('; ') : ''}`, issues.length === 0);
  check(`${type} email includes the report link and a Gmail draft link`, mail.body.includes(reportUrl) && mail.gmailLink.startsWith('https://mail.google.com/mail/?view=cm'));
  check(`${type} subject is under 90 characters`, mail.subject.length <= 90);
  if (!sampleMail) sampleMail = mail;
}

console.log('\n===== Sample article (Markdown) =====\n');
console.log(`# ${sample.title}\n`);
console.log(sample.markdown);
console.log('===== Sample guest post pitch =====\n');
console.log(`Subject: ${sampleMail.subject}\n`);
console.log(sampleMail.body);
console.log(failures ? `\n${failures} check(s) FAILED.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
