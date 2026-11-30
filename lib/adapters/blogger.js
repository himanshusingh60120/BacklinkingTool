import { env, envBool, fetchWithTimeout, missingEnv } from '../util.js';

// Blogger API v3: POST /blogger/v3/blogs/{blogId}/posts with an OAuth2 user token.
// Service accounts cannot post to Blogger, so a refresh token from your own Google account is used.

async function accessToken() {
  const res = await fetchWithTimeout(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env('BLOGGER_CLIENT_ID'),
        client_secret: env('BLOGGER_CLIENT_SECRET'),
        refresh_token: env('BLOGGER_REFRESH_TOKEN'),
        grant_type: 'refresh_token',
      }).toString(),
    },
    15000,
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Blogger OAuth refresh failed: ${data.error_description || data.error || `HTTP ${res.status}`}`);
  }
  return data.access_token;
}

export default {
  key: 'blogger',
  platform: 'Blogger',
  defaultEnabled: false,
  notes: 'Env: BLOGGER_BLOG_ID, BLOGGER_CLIENT_ID, BLOGGER_CLIENT_SECRET, BLOGGER_REFRESH_TOKEN. Optional: BLOGGER_IS_DRAFT. Keep posting volume low to avoid 403 blocks.',
  missingEnv: () => missingEnv(['BLOGGER_BLOG_ID', 'BLOGGER_CLIENT_ID', 'BLOGGER_CLIENT_SECRET', 'BLOGGER_REFRESH_TOKEN']),

  async publish(article) {
    const token = await accessToken();
    const blogId = env('BLOGGER_BLOG_ID');
    const isDraft = envBool('BLOGGER_IS_DRAFT', false);
    const res = await fetchWithTimeout(
      `https://www.googleapis.com/blogger/v3/blogs/${encodeURIComponent(blogId)}/posts/?isDraft=${isDraft}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'blogger#post',
          blog: { id: blogId },
          title: article.title,
          content: article.html,
          labels: (article.tags || []).slice(0, 5),
        }),
      },
      20000,
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: `Blogger ${res.status}: ${(data.error && data.error.message) || 'request failed'}` };
    return { ok: true, url: data.url || '', draft: isDraft };
  },
};
