// Box 3a: Tavily web search -> top links for one small question.
import { isDry, LIMITS } from './config.js';
import { mockSearch } from './mocks.js';

export async function search(query) {
  if (isDry()) return mockSearch(query);
  const key = process.env.TAVILY_API_KEY;
  if (!key) throw new Error('TAVILY_API_KEY is not set in .env');
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: LIMITS.linksPerQuestion, search_depth: 'basic' }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Tavily search failed: HTTP ${res.status}`);
  const data = await res.json();
  return (data.results ?? []).slice(0, LIMITS.linksPerQuestion).map((r) => ({
    title: r.title ?? r.url,
    url: r.url,
    snippet: r.content ?? '',
  }));
}
