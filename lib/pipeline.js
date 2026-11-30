import * as sheets from './sheets.js';
import { collectSitemapUrls, filterPageUrls, rankFresh, resolveSitemapUrl } from './sitemap.js';
import { extractPage, slugOnlySource } from './extract.js';
import { gatherContext } from './context.js';
import { composeArticle, deriveTopic } from './builder.js';
import { resolveActiveAdapters, seedTargetRows } from './adapters/index.js';
import { runProspectsForSitemap } from './prospects.js';
import { searchProvider } from './search.js';
import { env, envBool, envInt, fnv1a, hostKey, normUrl, sleep, tabNameForDomain, truncate } from './util.js';

// Orchestration shared by the UI routes (/api/plan, /api/process) and the daily cron (/api/cron).

export function maxFresh() {
  return Math.max(1, envInt('MAX_FRESH_COUNT', 20));
}

export function makeRunId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `R${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Creates the control tabs if needed. With syncTargets, also adds rows for adapters missing from _Target_Sites_DB. */
export async function bootstrap({ syncTargets = false } = {}) {
  const result = await sheets.ensureControlTabs(seedTargetRows());
  if (syncTargets && !result.created.includes(sheets.TARGETS_TAB)) {
    const existing = await sheets.readTargets();
    const known = new Set(existing.map((t) => t.adapterType));
    const missing = seedTargetRows().filter((row) => !known.has(row[2]));
    if (missing.length) await sheets.appendValues(`${sheets.quoteTab(sheets.TARGETS_TAB)}!A:E`, missing);
  }
  return result;
}

/** STAT_MODE: alternate (default, decided by a hash of the URL so it is deterministic), always, never. */
function statDecision(url) {
  const mode = env('STAT_MODE', 'alternate').toLowerCase();
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  return fnv1a(url) % 2 === 0;
}

function progressStatus(runId, position, total) {
  if (position && total) return position >= total ? `Done ${runId}: ${total} URL(s) processed` : `Running ${runId}: ${position}/${total}`;
  return `Last processed by ${runId}`;
}

/**
 * Step 1 of a publishing run: make sure the domain tab exists, read the sitemap, skip URLs already
 * in the tab, and return the freshest N.
 */
export async function planRun({ sitemapUrl, count, log = () => {}, logger = null }) {
  const resolved = await resolveSitemapUrl(sitemapUrl);
  const domain = hostKey(resolved);
  if (!domain) throw new Error('That does not look like a valid sitemap URL.');
  const tab = tabNameForDomain(domain);

  await bootstrap();
  const { gid } = await sheets.ensureTab(tab, sheets.PROPERTY_HEADERS);
  const runId = makeRunId();

  const writeStatus = async (status) => {
    const lastRun = new Date().toISOString();
    if (logger) logger.setIndex(domain, { lastRun, status });
    else await sheets.upsertIndexRow({ domain, sitemapUrl: resolved, tab, gid, lastRun, status });
  };

  let entries;
  try {
    entries = await collectSitemapUrls(resolved, { log });
  } catch (err) {
    await writeStatus(`Error reading sitemap: ${truncate(err.message, 140)}`);
    throw err;
  }

  const pages = rankFresh(filterPageUrls(entries, resolved));
  const { published, failures } = await sheets.readProcessed(tab);
  const retryLimit = Math.max(1, envInt('RETRY_LIMIT', 5));
  const fresh = pages.filter((p) => {
    const key = normUrl(p.url);
    return !published.has(key) && (failures.get(key) || 0) < retryLimit;
  });
  const picked = fresh.slice(0, count);
  await writeStatus(picked.length ? `Planned ${runId}: ${picked.length} URL(s)` : 'Up to date: no fresh URLs');

  return {
    runId,
    domain,
    tab,
    gid,
    sitemapUrl: resolved,
    sheetUrl: sheets.sheetUrl(gid),
    totals: { inSitemap: entries.length, pages: pages.length, alreadyDone: pages.length - fresh.length, fresh: fresh.length },
    picked: picked.map((p) => ({ url: p.url, lastmod: p.lastmod ? new Date(p.lastmod).toISOString().slice(0, 10) : '' })),
  };
}

/**
 * Step 2, once per URL: extract, build one variant per enabled platform, sanitize,
 * publish, and queue the sheet rows on the logger (the caller flushes).
 */
export async function processUrl({ url, runId, anchorOverride = '', dryRun = false, logger = null, targets = null, position = 0, total = 0 }) {
  const domain = hostKey(url);
  const tab = tabNameForDomain(domain);
  const result = { url, title: '', results: [], previews: [], notes: [] };
  const addRow = (row) => {
    if (!dryRun && logger) logger.add(tab, row);
  };
  const finish = () => {
    if (!dryRun && logger) logger.setIndex(domain, { lastRun: new Date().toISOString(), status: progressStatus(runId, position, total) });
    return result;
  };

  let source;
  try {
    source = await extractPage(url);
  } catch (err) {
    if (envBool('ALLOW_SLUG_FALLBACK', false)) {
      source = slugOnlySource(url);
      result.notes.push(`Source page could not be read (${err.message}); article built from the URL slug.`);
    } else {
      const message = `Could not read source page: ${err.message}`;
      result.results.push({ platform: '(source)', ok: false, status: 'Failed', url: '', error: message });
      addRow([runId, url, '(source)', '', '', 'Failed', truncate(message, 400)]);
      return finish();
    }
  }

  const topic = deriveTopic(source);
  const context = envBool('ENABLE_EXTERNAL_CONTEXT', true) ? await gatherContext(topic.core) : { wiki: null, works: [] };
  const includeStat = statDecision(url);
  const active = resolveActiveAdapters(targets || (await sheets.readTargets()));
  const jobs = active.length ? active : dryRun ? [{ target: { siteKey: 'preview' }, adapter: null, skip: null }] : [];
  if (!jobs.length) result.notes.push('No adapters are enabled in _Target_Sites_DB, so nothing was published.');

  for (const job of jobs) {
    const key = job.target.siteKey;
    const article = composeArticle({ source, topic, context, seedKey: `${url}|${key}`, includeStat, anchorOverride });
    if (!result.title) result.title = article.title;

    if (dryRun) {
      result.previews.push({
        platform: key,
        title: article.title,
        markdown: article.markdown,
        words: article.wordCount,
        statUsed: article.statUsed,
        violations: article.violations,
        wouldSkip: job.skip,
      });
      continue;
    }
    if (job.skip) {
      result.results.push({ platform: key, ok: false, status: 'Skipped', url: '', error: job.skip });
      addRow([runId, url, key, '', article.anchorText, 'Skipped', job.skip]);
      continue;
    }
    if (article.violations.length) {
      const message = `Blocked by sanitizer check: ${article.violations.join('; ')}`;
      result.results.push({ platform: key, ok: false, status: 'Failed', url: '', error: message });
      addRow([runId, url, key, '', article.anchorText, 'Failed', truncate(message, 400)]);
      continue;
    }

    let outcome;
    try {
      outcome = await job.adapter.publish(article);
    } catch (err) {
      outcome = { ok: false, error: err.message };
    }
    const ok = Boolean(outcome && outcome.ok);
    const publishedUrl = (outcome && outcome.url) || '';
    const status = ok ? (outcome.draft ? 'Published (draft)' : 'Published') : 'Failed';
    const details = ok
      ? `${article.wordCount} words; growth stat ${article.statUsed ? 'included' : 'omitted'}; context: ${article.contextUsed.join(', ') || 'none'}`
      : truncate((outcome && outcome.error) || 'Unknown error', 400);
    result.results.push({ platform: key, ok, status, url: publishedUrl, error: ok ? '' : details });
    addRow([runId, url, key, publishedUrl, article.anchorText, status, details]);
    await sleep(Math.max(0, envInt('PUBLISH_DELAY_MS', 1200)));
  }
  return finish();
}

/**
 * Daily cron: for every property in _Properties_Index whose Status does not start with "Paused":
 *   1. publishes CRON_FRESH_COUNT fresh URLs, if at least one adapter is enabled and configured
 *   2. finds prospects for PROSPECT_CRON_COUNT reports, if that is above 0 and a search key is set
 */
export async function runCron() {
  const started = Date.now();
  const deadline = started + Math.max(30, envInt('CRON_TIME_BUDGET_SEC', 240)) * 1000;
  const count = Math.min(Math.max(envInt('CRON_FRESH_COUNT', 3), 1), maxFresh());
  const prospectCount = Math.max(0, envInt('PROSPECT_CRON_COUNT', 0));

  await bootstrap();
  const [index, targets] = await Promise.all([sheets.readIndex(), sheets.readTargets()]);
  const canPublish = resolveActiveAdapters(targets).some((job) => !job.skip);
  const canProspect = prospectCount > 0 && Boolean(searchProvider());
  const logger = new sheets.RunLogger();
  const report = [];

  for (const prop of index) {
    if (!prop.sitemapUrl || /^paused/i.test(prop.status)) {
      report.push({ domain: prop.domain, skipped: 'paused or no sitemap URL' });
      continue;
    }
    if (Date.now() > deadline) {
      report.push({ domain: prop.domain, skipped: 'time budget used up, will run next time' });
      continue;
    }
    const entry = { domain: prop.domain, picked: 0, processed: 0, published: 0, failed: 0, prospects: 0 };
    const status = [];

    if (canPublish) {
      try {
        const plan = await planRun({ sitemapUrl: prop.sitemapUrl, count, logger });
        entry.picked = plan.picked.length;
        for (let i = 0; i < plan.picked.length; i++) {
          if (Date.now() > deadline) {
            entry.note = 'stopped early: time budget';
            break;
          }
          let r = null;
          try {
            r = await processUrl({ url: plan.picked[i].url, runId: plan.runId, logger, targets, position: i + 1, total: plan.picked.length });
          } finally {
            // Write after every URL so a timeout can never lose the record of a published post.
            await logger.flush();
          }
          entry.processed++;
          entry.published += r.results.filter((x) => x.ok).length;
          entry.failed += r.results.filter((x) => x.status === 'Failed').length;
        }
        status.push(plan.picked.length ? `${entry.processed}/${plan.picked.length} URL(s), ${entry.published} post(s)` : 'no fresh URLs to publish');
      } catch (err) {
        entry.error = err.message;
        status.push(`publish error: ${truncate(err.message, 120)}`);
      }
    }

    if (canProspect && Date.now() < deadline) {
      try {
        const found = await runProspectsForSitemap({ sitemapUrl: prop.sitemapUrl, count: prospectCount, deadline });
        entry.prospects = found.added;
        status.push(`${found.added} prospect(s) from ${found.reports} report(s)`);
      } catch (err) {
        entry.prospectError = err.message;
        status.push(`prospect error: ${truncate(err.message, 120)}`);
      }
    }

    if (!canPublish && !canProspect) status.push('nothing to do (no adapters enabled and PROSPECT_CRON_COUNT is 0)');
    logger.setIndex(prop.domain, { lastRun: new Date().toISOString(), status: `Cron: ${status.join('; ')}` });
    await logger.flush();
    report.push(entry);
  }
  return { tookSec: Math.round((Date.now() - started) / 1000), publishing: canPublish, prospecting: canProspect, properties: report };
}
