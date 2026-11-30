import { env, fetchWithTimeout, missingEnv, userAgent } from '../util.js';

// Self-hosted WordPress REST API with an Application Password (Users > Profile > Application Passwords).

export default {
  key: 'wordpress',
  platform: 'WordPress (self-hosted)',
  defaultEnabled: false,
  notes: 'Env: WP_URL, WP_USERNAME, WP_APP_PASSWORD. Optional: WP_STATUS (publish or draft), WP_API_PATH.',
  missingEnv: () => missingEnv(['WP_URL', 'WP_USERNAME', 'WP_APP_PASSWORD']),

  async publish(article) {
    const base = env('WP_URL').replace(/\/+$/, '');
    const path = env('WP_API_PATH', '/wp-json/wp/v2/posts');
    const status = env('WP_STATUS', 'publish');
    const auth = Buffer.from(`${env('WP_USERNAME')}:${env('WP_APP_PASSWORD')}`).toString('base64');
    const res = await fetchWithTimeout(
      `${base}${path}`,
      {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', 'User-Agent': userAgent() },
        body: JSON.stringify({ title: article.title, content: article.html, excerpt: article.description, status }),
      },
      20000,
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: `WordPress ${res.status}: ${data.message || 'request failed'}` };
    return { ok: true, url: data.link || '', draft: status !== 'publish' };
  },
};
