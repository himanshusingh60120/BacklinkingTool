import { env, fetchWithTimeout, userAgent } from './util.js';
import { isCleanSentence } from './sanitize.js';

// Optional background context from free public APIs. Every lookup is best effort:
// if a service is slow, blocked or returns nothing relevant, the article is built without it.

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'market', 'global', 'industry', 'based']);

function keywords(query) {
  return String(query)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
}

async function getJson(url, timeoutMs = 7000) {
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': userAgent(), Accept: 'application/json' } }, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Wikipedia search, then the REST summary for the best hit (skipped if unrelated or a disambiguation page). */
export async function wikipediaContext(query) {
  const search = await getJson(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srnamespace=0&srlimit=1&srsearch=${encodeURIComponent(query)}`,
  );
  const hit = search && search.query && search.query.search && search.query.search[0];
  if (!hit || !hit.title) return null;
  const title = String(hit.title);
  const words = keywords(query);
  if (words.length && !words.some((w) => title.toLowerCase().includes(w))) return null;

  const pageKey = encodeURIComponent(title.replace(/ /g, '_'));
  const summary = await getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${pageKey}`);
  if (!summary || summary.type === 'disambiguation' || !summary.extract) return null;
  const pageUrl = summary.content_urls && summary.content_urls.desktop && summary.content_urls.desktop.page;
  return { title: summary.title || title, extract: summary.extract, url: pageUrl || `https://en.wikipedia.org/wiki/${pageKey}` };
}

/** Recent research papers on the topic. OpenAlex has required a (free) API key since February 2026. */
export async function openAlexContext(query) {
  const apiKey = env('OPENALEX_API_KEY');
  if (!apiKey) return [];
  const params = new URLSearchParams({
    search: query,
    per_page: '5',
    filter: `from_publication_date:${new Date().getFullYear() - 3}-01-01`,
    select: 'id,display_name,doi,publication_year',
    api_key: apiKey,
  });
  const data = await getJson(`https://api.openalex.org/works?${params.toString()}`);
  const words = keywords(query);
  return (data.results || [])
    .map((w) => ({
      title: String(w.display_name || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
      year: w.publication_year || '',
      url: w.doi || w.id || '',
    }))
    .filter((w) => w.title.length >= 15 && w.title.length <= 180 && w.url && isCleanSentence(w.title))
    .filter((w) => !words.length || words.some((k) => w.title.toLowerCase().includes(k)))
    .slice(0, 3);
}

export async function gatherContext(topicCore) {
  const query = String(topicCore || '').trim();
  if (query.length < 3) return { wiki: null, works: [] };
  const [wiki, works] = await Promise.allSettled([wikipediaContext(query), openAlexContext(query)]);
  return {
    wiki: wiki.status === 'fulfilled' ? wiki.value : null,
    works: works.status === 'fulfilled' ? works.value : [],
  };
}
