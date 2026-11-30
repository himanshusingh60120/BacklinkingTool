import { allowMethods, handleError, readBody, requireAppPassword, sendJson } from '../lib/http.js';
import { bootstrap, maxFresh } from '../lib/pipeline.js';
import { findProspectsForReport, planProspects } from '../lib/prospects.js';

// POST /api/prospects
//   { action: "plan", sitemapUrl, count }  picks report URLs not yet scanned for prospects
//   { action: "find", reportUrl }          searches, finds contacts, writes rows with ready-to-send emails

export default async function handler(req, res) {
  if (!allowMethods(req, res, ['POST'])) return;
  if (!requireAppPassword(req, res)) return;
  try {
    const body = readBody(req);

    if (body.action === 'plan') {
      const sitemapUrl = String(body.sitemapUrl || '').trim();
      if (!/^https?:\/\/\S+$/i.test(sitemapUrl)) {
        sendJson(res, 400, { ok: false, error: 'Enter a full sitemap URL that starts with http:// or https://' });
        return;
      }
      const count = Math.min(Math.max(parseInt(body.count, 10) || 2, 1), maxFresh());
      await bootstrap();
      const logs = [];
      const plan = await planProspects({ sitemapUrl, count, log: (message) => logs.push(message) });
      sendJson(res, 200, { ok: true, ...plan, logs });
      return;
    }

    if (body.action === 'find') {
      const reportUrl = String(body.reportUrl || '').trim();
      if (!/^https?:\/\/\S+$/i.test(reportUrl)) {
        sendJson(res, 400, { ok: false, error: 'Missing or invalid reportUrl.' });
        return;
      }
      const result = await findProspectsForReport(reportUrl);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    sendJson(res, 400, { ok: false, error: 'Unknown action. Use "plan" or "find".' });
  } catch (err) {
    handleError(res, err);
  }
}
