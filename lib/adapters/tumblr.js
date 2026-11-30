import crypto from 'node:crypto';
import { env, fetchWithTimeout, missingEnv, userAgent } from '../util.js';

// Tumblr (experimental): legacy text-post endpoint signed with OAuth 1.0a (tokens do not expire).

const enc = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function oauthHeader(method, url, params) {
  const oauth = {
    oauth_consumer_key: env('TUMBLR_CONSUMER_KEY'),
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: env('TUMBLR_TOKEN'),
    oauth_version: '1.0',
  };
  const all = { ...params, ...oauth };
  const paramString = Object.keys(all)
    .map((k) => [enc(k), enc(all[k])])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const baseString = [method.toUpperCase(), enc(url), enc(paramString)].join('&');
  const signingKey = `${enc(env('TUMBLR_CONSUMER_SECRET'))}&${enc(env('TUMBLR_TOKEN_SECRET'))}`;
  oauth.oauth_signature = crypto.createHmac('sha1', signingKey).update(baseString).digest('base64');
  return `OAuth ${Object.keys(oauth)
    .sort()
    .map((k) => `${enc(k)}="${enc(oauth[k])}"`)
    .join(', ')}`;
}

export default {
  key: 'tumblr',
  platform: 'Tumblr (experimental)',
  defaultEnabled: false,
  notes: 'Env: TUMBLR_BLOG, TUMBLR_CONSUMER_KEY, TUMBLR_CONSUMER_SECRET, TUMBLR_TOKEN, TUMBLR_TOKEN_SECRET. Optional: TUMBLR_STATE.',
  missingEnv: () => missingEnv(['TUMBLR_BLOG', 'TUMBLR_CONSUMER_KEY', 'TUMBLR_CONSUMER_SECRET', 'TUMBLR_TOKEN', 'TUMBLR_TOKEN_SECRET']),

  async publish(article) {
    const blog = env('TUMBLR_BLOG').replace(/^https?:\/\//, '').replace(/\/+$/, '');
    const host = blog.includes('.') ? blog : `${blog}.tumblr.com`;
    const url = `https://api.tumblr.com/v2/blog/${host}/post`;
    const params = {
      type: 'text',
      state: env('TUMBLR_STATE', 'published'),
      format: 'html',
      title: article.title,
      body: article.html,
      tags: (article.tags || []).join(','),
    };
    const body = Object.entries(params)
      .map(([k, v]) => `${enc(k)}=${enc(v)}`)
      .join('&');
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          Authorization: oauthHeader('POST', url, params),
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': userAgent(),
        },
        body,
      },
      20000,
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const first = data.errors && data.errors[0];
      const reason = (first && (first.detail || first.title)) || (data.meta && data.meta.msg) || 'request failed';
      return { ok: false, error: `Tumblr ${res.status}: ${reason}` };
    }
    const id = data.response && (data.response.id_string || data.response.id);
    return { ok: true, url: id ? `https://${host}/post/${id}` : '', draft: params.state !== 'published' };
  },
};
