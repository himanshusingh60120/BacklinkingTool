import { allowMethods, handleError, readBody, requireAppPassword, sendJson } from '../lib/http.js';
import { makeRunId, processUrl } from '../lib/pipeline.js';
import { RunLogger } from '../lib/sheets.js';

// POST /api/process { url, runId, anchorText?, dryRun?, position?, total? }
// Builds and publishes one URL, then writes all of its sheet rows in a single values.batchUpdate.

export default async function handler(req, res) {
  if (!allowMethods(req, res, ['POST'])) return;
  if (!requireAppPassword(req, res)) return;
  try {
    const body = readBody(req);
    const url = String(body.url || '').trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      sendJson(res, 400, { ok: false, error: 'Missing or invalid url.' });
      return;
    }
    const dryRun = Boolean(body.dryRun);
    const logger = dryRun ? null : new RunLogger();
    const runId = String(body.runId || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40) || makeRunId();

    let result = null;
    let failure = null;
    try {
      result = await processUrl({
        url,
        runId,
        anchorOverride: String(body.anchorText || '').trim().slice(0, 120),
        dryRun,
        logger,
        position: parseInt(body.position, 10) || 0,
        total: parseInt(body.total, 10) || 0,
      });
    } catch (err) {
      failure = err;
    }
    // Always flush, even after an error, so anything already published is recorded.
    if (logger) {
      try {
        const flushed = await logger.flush();
        if (result) result.rowsWritten = flushed.written;
      } catch (err) {
        if (!failure) failure = new Error(`Published, but writing to the Google Sheet failed: ${err.message}`);
      }
    }
    if (failure) throw failure;
    sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    handleError(res, err);
  }
}
