// Offline check of the article builder, the strict sanitizer and the prospect finder helpers.
// No network, no credentials. Run with:  npm run selftest   (or: node scripts/selftest.js)

import { composeArticle, deriveTopic } from '../lib/builder.js';
import { findViolations, sanitizeMarkdown } from '../lib/sanitize.js';
import { markdownToHtml } from '../lib/markdown.js';
import { classifyProspect, composeOutreach, findEmails, pickEmail, scoreProspect } from '../lib/prospects.js';

let failures = 0;
function check(label, condition) {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}`);
  if (!condition) failures++;
}

// A deliberately messy source page: dollar figures, several percentages, em dashes, en dashes, double hyphens.
const source = {
  url: 'https://www.example.com/pet-food-market-1234',
  title: 'Pet Food Market Size, Share, Growth & Industry Analysis, 2024\u20132031',
  h1: 'Pet Food Market Size, Share, Growth & Industry Analysis, By Product (Dry, Wet), 2024\u20132031',
  description: 'The global pet food market size was valued at USD 112.4 billion in 2023 \u2014 and is set to grow. Premiumization is changing how owners shop for pet nutrition.',
  sections: [
    {
      heading: 'Market Driver',
      paragraphs: [
        'Rising pet ownership \u2014 especially among younger households \u2014 is lifting demand for premium nutrition.',
        'The market is projected to grow at a CAGR of 6.2% from 2024 to 2031.',
      ],
      bullets: [],
    },
    {
      heading: 'Market Challenge',
      paragraphs: ['Volatile ingredient costs put pressure on manufacturers -- particularly smaller brands. Revenue of $4 million was lost.'],
      bullets: [],
    },
    { heading: 'MARKET TREND', paragraphs: ['Brands are investing in sustainable packaging and transparent sourcing to win trust.'], bullets: [] },
    { heading: 'Frequently Asked Questions', paragraphs: ['What is the market size? It is USD 120 billion.'], bullets: [] },
  ],
  growth: { value: '6.2', isCagr: true, endYear: '2031' },
};

const context = {
  wiki: {
    title: 'Pet food',
    url: 'https://en.wikipedia.org/wiki/Pet_food',
    extract: 'Pet food is animal feed intended for consumption by pets. Typically sold in pet stores and supermarkets, it is usually specific to the type of animal.',
  },
  works: [{ title: 'Consumer attitudes toward pet food \u2014 a review', year: 2025, url: 'https://doi.org/10.1000/xyz(1)' }],
};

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
    check(`${tag}: links to the source URL once`, article.markdown.split(source.url).length - 1 === 1);
    check(`${tag}: growth stat ${includeStat ? 'present' : 'absent'}`, article.statUsed === includeStat);
    if (!sample && includeStat) sample = article;
  }
}

// 4. Determinism: same input, same output
const a1 = composeArticle({ source, topic, context, seedKey: `${source.url}|devto`, includeStat: true });
const a2 = composeArticle({ source, topic, context, seedKey: `${source.url}|devto`, includeStat: true });
check('same URL and platform always produce the same article', a1.markdown === a2.markdown && a1.title === a2.title);

// 5. Prospect finder helpers
check('classifies a write-for-us page as a guest post', classifyProspect({ url: 'https://fitblog.com/write-for-us', title: 'Write for Us', snippet: '' }) === 'guest_post');
check('classifies a resources page', classifyProspect({ url: 'https://fitblog.org/resources', title: 'Fitness Resources', snippet: '' }) === 'resource_page');
check('classifies a directory', classifyProspect({ url: 'https://fitlist.com/vendors', title: 'Fitness App Directory', snippet: '' }) === 'directory');
check('classifies a blog post', classifyProspect({ url: 'https://fitnews.com/blog/apps', title: 'Top apps this year', snippet: '' }) === 'blog');

const cfKey = 0x2a;
const cfHex = cfKey.toString(16).padStart(2, '0') + [...'editor@fitblog.com'].map((ch) => (ch.charCodeAt(0) ^ cfKey).toString(16).padStart(2, '0')).join('');
const emails = findEmails(`<a href="mailto:info@fitblog.com">Mail</a> <img src="logo@2x.png"> user@example.com <a href="/cdn-cgi/l/email-protection#${cfHex}">x</a> jane [at] gmail [dot] com`);
check(`finds mailto and Cloudflare-protected emails (${emails.join(', ')})`, emails.includes('info@fitblog.com') && emails.includes('editor@fitblog.com'));
check('ignores image names and example addresses', !emails.some((e) => /2x\.png|example\.com/.test(e)));
check('prefers editor@ on the prospect domain', pickEmail(['jane@gmail.com', 'info@fitblog.com', 'editor@fitblog.com'], 'fitblog.com') === 'editor@fitblog.com');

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
console.log('===== Sample outreach email =====\n');
console.log(`Subject: ${sampleMail.subject}\n`);
console.log(sampleMail.body);
console.log(failures ? `\n${failures} check(s) FAILED.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
