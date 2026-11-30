import crypto from 'node:crypto';
import { env } from './util.js';

export function sendJson(res, status, data) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(data);
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function allowMethods(req, res, methods) {
  if (methods.includes(req.method)) return true;
  res.setHeader('Allow', methods.join(', '));
  sendJson(res, 405, { ok: false, error: `Method not allowed. Use ${methods.join(' or ')}.` });
  return false;
}

/** Every /api route except the cron route requires the x-app-password header. */
export function requireAppPassword(req, res) {
  const expected = env('APP_ACCESS_PASSWORD');
  if (!expected) {
    sendJson(res, 500, {
      ok: false,
      error: 'APP_ACCESS_PASSWORD is not set. Add it in Vercel > Project > Settings > Environment Variables, then redeploy.',
    });
    return false;
  }
  const given = String(req.headers['x-app-password'] || '');
  if (!given || !safeEqual(given, expected)) {
    sendJson(res, 401, { ok: false, error: 'Wrong or missing access password.' });
    return false;
  }
  return true;
}

/** Vercel cron sends "Authorization: Bearer <CRON_SECRET>". The UI may also trigger it with the app password. */
export function requireCronOrPassword(req, res) {
  const secret = env('CRON_SECRET');
  const auth = String(req.headers.authorization || '');
  if (secret && auth && safeEqual(auth, `Bearer ${secret}`)) return true;
  const password = env('APP_ACCESS_PASSWORD');
  const given = String(req.headers['x-app-password'] || '');
  if (password && given && safeEqual(given, password)) return true;
  sendJson(res, 401, {
    ok: false,
    error: secret ? 'Unauthorized.' : 'CRON_SECRET is not set, so scheduled runs are rejected. Add it in Vercel and redeploy.',
  });
  return false;
}

export function readBody(req) {
  const body = req.body;
  if (body && typeof body === 'object' && !Buffer.isBuffer(body)) return body;
  const text = Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : '';
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

export function handleError(res, err) {
  console.error(err);
  sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
}
