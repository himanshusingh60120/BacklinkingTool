import { env, envBool, fetchWithTimeout, missingEnv, userAgent } from '../util.js';

// DEV Community (Forem) API: POST https://dev.to/api/articles with the api-key header.

export default {
  key: 'devto',
  platform: 'DEV Community',
  defaultEnabled: true,
  notes: 'Env: DEVTO_API_KEY. Optional: DEVTO_PUBLISHED (true or false), DEVTO_TAGS (comma list).',
  missingEnv: () => missingEnv(['DEVTO_API_KEY']),

  async publish(article) {
    const published = envBool('DEVTO_PUBLISHED', true);
    const tags = [
      ...new Set(
        [...env('DEVTO_TAGS').split(','), ...(article.tags || [])]
          .map((tag) => String(tag).toLowerCase().replace(/[^a-z0-9]/g, ''))
          .filter(Boolean),
      ),
    ].slice(0, 4);

    const res = await fetchWithTimeout(
      'https://dev.to/api/articles',
      {
        method: 'POST',
        headers: {
          'api-key': env('DEVTO_API_KEY'),
          'Content-Type': 'application/json',
          Accept: 'application/vnd.forem.api-v1+json',
          'User-Agent': userAgent(),
        },
        body: JSON.stringify({
          article: {
            title: article.title,
            body_markdown: article.markdown,
            published,
            tags,
            description: article.description,
          },
        }),
      },
      20000,
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = data.error || data.message || JSON.stringify(data).slice(0, 200);
      return { ok: false, error: `DEV ${res.status}: ${reason}` };
    }
    return { ok: true, url: data.url || (data.path ? `https://dev.to${data.path}` : ''), draft: !published };
  },
};
