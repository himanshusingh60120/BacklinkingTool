import { env, fetchWithTimeout, missingEnv, shortHash, userAgent } from '../util.js';

// GitHub REST API: PUT /repos/{owner}/{repo}/contents/{path} commits a Markdown file.
// GITHUB_FORMAT=jekyll  -> _posts/YYYY-MM-DD-slug.md for GitHub Pages (default)
// GITHUB_FORMAT=zenn    -> articles/slug.md for a Zenn-linked repo
// GITHUB_FORMAT=plain   -> posts/YYYY-MM-DD-slug.md
// Point this at a SEPARATE blog repo, not the BacklinkingTool repo (every commit there would redeploy the tool).

const yaml = (value) => JSON.stringify(String(value ?? ''));
const pad = (n) => String(n).padStart(2, '0');

function jekyllDate(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`;
}

/** Zenn slugs must be 12 to 50 characters of a-z, 0-9, hyphen or underscore. */
function zennSlug(slug) {
  let s = String(slug)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
  if (s.length < 12) s = `${s}-post-${shortHash(slug, 6)}`.replace(/^-+/, '').slice(0, 50);
  return s;
}

function buildFile(article, now) {
  const format = env('GITHUB_FORMAT', 'jekyll').toLowerCase();
  const ymd = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
  const tags = (article.tags || []).map((t) => String(t).toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);

  if (format === 'zenn') {
    const slug = zennSlug(article.slug);
    const user = env('ZENN_USERNAME');
    return {
      path: `${env('GITHUB_CONTENT_DIR', 'articles')}/${slug}.md`,
      content: ['---', `title: ${yaml(article.title)}`, 'emoji: "📝"', 'type: "idea"', `topics: [${tags.slice(0, 5).map(yaml).join(', ')}]`, 'published: true', '---', '', article.markdown].join('\n'),
      publicUrl: user ? `https://zenn.dev/${user}/articles/${slug}` : '',
    };
  }

  if (format === 'plain') {
    return {
      path: `${env('GITHUB_CONTENT_DIR', 'posts')}/${ymd}-${article.slug}.md`,
      content: `# ${article.title}\n\n${article.markdown}`,
      publicUrl: '',
    };
  }

  const base = env('GITHUB_PAGES_BASE_URL').replace(/\/+$/, '');
  const permalink = env('GITHUB_PAGES_PERMALINK', '/:year/:month/:day/:slug.html')
    .replace(':year', ymd.slice(0, 4))
    .replace(':month', ymd.slice(5, 7))
    .replace(':day', ymd.slice(8, 10))
    .replace(':slug', article.slug);
  return {
    path: `${env('GITHUB_CONTENT_DIR', '_posts')}/${ymd}-${article.slug}.md`,
    content: [
      '---',
      'layout: post',
      `title: ${yaml(article.title)}`,
      `date: ${jekyllDate(now)}`,
      `description: ${yaml(article.description)}`,
      `tags: [${tags.map(yaml).join(', ')}]`,
      '---',
      '',
      article.markdown,
    ].join('\n'),
    publicUrl: base ? `${base}${permalink}` : '',
  };
}

export default {
  key: 'github',
  platform: 'GitHub (Pages or Zenn)',
  defaultEnabled: true,
  notes: 'Env: GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO (a separate blog repo). Optional: GITHUB_BRANCH, GITHUB_FORMAT (jekyll, zenn, plain), GITHUB_CONTENT_DIR, GITHUB_PAGES_BASE_URL, ZENN_USERNAME.',
  missingEnv: () => missingEnv(['GITHUB_TOKEN', 'GITHUB_OWNER', 'GITHUB_REPO']),

  async publish(article) {
    const owner = env('GITHUB_OWNER');
    const repo = env('GITHUB_REPO');
    const branch = env('GITHUB_BRANCH', 'main');
    const file = buildFile(article, new Date());
    const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${file.path
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`;
    const headers = {
      Authorization: `Bearer ${env('GITHUB_TOKEN')}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': userAgent(),
    };

    // If the same file already exists (re-run on the same day), update it instead of failing.
    let sha;
    const existing = await fetchWithTimeout(`${endpoint}?ref=${encodeURIComponent(branch)}`, { headers }, 15000);
    if (existing.ok) {
      const info = await existing.json().catch(() => ({}));
      sha = info.sha;
    }

    const res = await fetchWithTimeout(
      endpoint,
      {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `Add post: ${article.title}`,
          content: Buffer.from(file.content, 'utf8').toString('base64'),
          branch,
          ...(sha ? { sha } : {}),
        }),
      },
      20000,
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: `GitHub ${res.status}: ${data.message || 'request failed'}` };
    return { ok: true, url: file.publicUrl || (data.content && data.content.html_url) || '' };
  },
};
