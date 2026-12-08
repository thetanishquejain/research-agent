// Box 3a: Tavily web search -> top links for one small question.
import { spawn } from 'node:child_process';
import { isDry, LIMITS } from './config.js';
import { mockSearch } from './mocks.js';

// No API key in .env? Use the Tavily CLI's own login (`tvly login`). The query goes in through stdin
// and the arguments are fixed, so search text never reaches a shell command line.
function viaCli(query) {
  return new Promise((resolve, reject) => {
    const child = spawn(`tvly search - --json --max-results ${Number(LIMITS.linksPerQuestion)}`, {
      shell: true, // needed on Windows to run tvly.cmd; the command text is constant
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 60000,
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error('Tavily CLI search failed (run `tvly login`, or set TAVILY_API_KEY in .env)'));
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error('Tavily CLI returned unreadable output'));
      }
    });
    child.stdin.end(query);
  });
}

export async function search(query) {
  if (isDry()) return mockSearch(query);
  const key = process.env.TAVILY_API_KEY;
  let data;
  if (key) {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, max_results: LIMITS.linksPerQuestion, search_depth: 'basic' }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`Tavily search failed: HTTP ${res.status}`);
    data = await res.json();
  } else {
    data = await viaCli(query);
  }
  return (data.results ?? []).slice(0, LIMITS.linksPerQuestion).map((r) => ({
    title: r.title ?? r.url,
    url: r.url,
    snippet: r.content ?? '',
  }));
}
