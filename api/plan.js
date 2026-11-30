import { allowMethods, handleError, readBody, requireAppPassword, sendJson } from '../lib/http.js';
import { maxFresh, planRun } from '../lib/pipeline.js';

// POST /api/plan { sitemapUrl, count }
// Creates the domain tab if needed, parses the sitemap and returns the freshest unprocessed URLs.

export default async function handler(req, res) {
  if (!allowMethods(req, res, ['POST'])) return;
  if (!requireAppPassword(req, res)) return;
  try {
    const body = readBody(req);
    const sitemapUrl = String(body.sitemapUrl || '').trim();
    if (!/^https?:\/\/\S+$/i.test(sitemapUrl)) {
      sendJson(res, 400, { ok: false, error: 'Enter a full sitemap URL that starts with http:// or https://' });
      return;
    }
    const count = Math.min(Math.max(parseInt(body.count, 10) || 3, 1), maxFresh());
    const logs = [];
    const plan = await planRun({ sitemapUrl, count, log: (message) => logs.push(message) });
    sendJson(res, 200, { ok: true, ...plan, logs });
  } catch (err) {
    handleError(res, err);
  }
}
