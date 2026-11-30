import { env, fetchWithTimeout, userAgent } from './util.js';

// Web search for the prospect finder.
// Google's own Custom Search JSON API no longer accepts new customers, so three alternatives are supported.
// The first provider with a key is used, unless SEARCH_PROVIDER names one explicitly.
//   serper : Google results, 2,500 free searches once, no card      (SERPER_API_KEY)
//   tavily : 1,000 free searches every month, no card                 (TAVILY_API_KEY)
//   brave  : small free monthly credit, card required                 (BRAVE_API_KEY)

const PROVIDERS = {
  serper: { envKey: 'SERPER_API_KEY', label: 'Serper (Google results)' },
  tavily: { envKey: 'TAVILY_API_KEY', label: 'Tavily' },
  brave: { envKey: 'BRAVE_API_KEY', label: 'Brave Search' },
};

export function searchProvider() {
  const chosen = env('SEARCH_PROVIDER').toLowerCase();
  if (chosen) return PROVIDERS[chosen] && env(PROVIDERS[chosen].envKey) ? chosen : '';
  return Object.keys(PROVIDERS).find((name) => env(PROVIDERS[name].envKey)) || '';
}

export function searchProviderLabel() {
  const name = searchProvider();
  return name ? PROVIDERS[name].label : '';
}

const stripTags = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

async function readJson(res, label) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    let reason = data.message || data.detail || data.error || `HTTP ${res.status}`;
    if (typeof reason !== 'string') reason = JSON.stringify(reason).slice(0, 200);
    throw new Error(`${label} ${res.status}: ${reason}`);
  }
  return data;
}

/** Returns [{ title, url, snippet }]. */
export async function webSearch(query, { count = 10 } = {}) {
  const provider = searchProvider();
  if (!provider) throw new Error('No search API key set. Add TAVILY_API_KEY, SERPER_API_KEY or BRAVE_API_KEY in Vercel, then redeploy.');
  const n = Math.max(1, Math.min(count, 20));

  if (provider === 'serper') {
    const res = await fetchWithTimeout(
      'https://google.serper.dev/search',
      {
        method: 'POST',
        headers: { 'X-API-KEY': env('SERPER_API_KEY'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: query, num: n, gl: env('SEARCH_COUNTRY', 'us').toLowerCase(), hl: 'en' }),
      },
      15000,
    );
    const data = await readJson(res, 'Serper');
    return (data.organic || []).map((r) => ({ title: stripTags(r.title), url: r.link || '', snippet: stripTags(r.snippet) }));
  }

  if (provider === 'tavily') {
    const res = await fetchWithTimeout(
      'https://api.tavily.com/search',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env('TAVILY_API_KEY')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, max_results: n, search_depth: 'basic', include_answer: false }),
      },
      20000,
    );
    const data = await readJson(res, 'Tavily');
    return (data.results || []).map((r) => ({ title: stripTags(r.title), url: r.url || '', snippet: stripTags(r.content).slice(0, 400) }));
  }

  const params = new URLSearchParams({ q: query, count: String(n) });
  const res = await fetchWithTimeout(
    `https://api.search.brave.com/res/v1/web/search?${params.toString()}`,
    { headers: { Accept: 'application/json', 'X-Subscription-Token': env('BRAVE_API_KEY'), 'User-Agent': userAgent() } },
    15000,
  );
  const data = await readJson(res, 'Brave');
  return ((data.web && data.web.results) || []).map((r) => ({ title: stripTags(r.title), url: r.url || '', snippet: stripTags(r.description) }));
}
