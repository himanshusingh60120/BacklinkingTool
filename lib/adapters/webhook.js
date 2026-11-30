import { env, fetchWithTimeout, missingEnv, userAgent } from '../util.js';

// Generic adapter for any custom REST endpoint you control.
// Request:  POST JSON { title, markdown, html, sourceUrl, anchorText, description, tags, slug }
// Response: JSON { "url": "https://..." }   (or { "ok": false, "error": "..." } on failure)

export default {
  key: 'webhook',
  platform: 'Custom REST endpoint',
  defaultEnabled: false,
  notes: 'Env: CUSTOM_WEBHOOK_URL. Optional: CUSTOM_WEBHOOK_AUTH (full Authorization header value). Should reply with {"url": "..."}.',
  missingEnv: () => missingEnv(['CUSTOM_WEBHOOK_URL']),

  async publish(article) {
    const headers = { 'Content-Type': 'application/json', 'User-Agent': userAgent() };
    if (env('CUSTOM_WEBHOOK_AUTH')) headers.Authorization = env('CUSTOM_WEBHOOK_AUTH');
    const res = await fetchWithTimeout(
      env('CUSTOM_WEBHOOK_URL'),
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: article.title,
          markdown: article.markdown,
          html: article.html,
          sourceUrl: article.sourceUrl,
          anchorText: article.anchorText,
          description: article.description,
          tags: article.tags,
          slug: article.slug,
        }),
      },
      20000,
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) return { ok: false, error: `Webhook ${res.status}: ${data.error || data.message || 'request failed'}` };
    return { ok: true, url: data.url || '' };
  },
};
