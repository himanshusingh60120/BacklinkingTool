import { allowMethods, handleError, requireCronOrPassword, sendJson } from '../lib/http.js';
import { runCron } from '../lib/pipeline.js';

// GET /api/cron : called once a day by Vercel Cron (see vercel.json) with Authorization: Bearer CRON_SECRET.
// The UI's "Run daily batch now" button calls it with the app password instead.

export default async function handler(req, res) {
  if (!allowMethods(req, res, ['GET'])) return;
  if (!requireCronOrPassword(req, res)) return;
  try {
    const summary = await runCron();
    sendJson(res, 200, { ok: true, ...summary });
  } catch (err) {
    handleError(res, err);
  }
}
