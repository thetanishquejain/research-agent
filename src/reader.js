// Box 3b: turn a URL into clean page text (Firecrawl if a key is set, else plain fetch).
import { isDry, LIMITS } from './config.js';
import { mockPage } from './mocks.js';

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$)/i;

function checkUrl(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('only http(s) URLs are allowed');
  if (PRIVATE_HOST.test(u.hostname)) throw new Error('private/local addresses are not allowed');
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

export function htmlToText(html) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
  const text = html
    .replace(/<(head|script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m])
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return { title, text };
}

async function viaFirecrawl(url) {
  const res = await fetch('https://api.firecrawl.dev/v1/scrape', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` },
    body: JSON.stringify({ url, formats: ['markdown'], onlyMainContent: true }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Firecrawl HTTP ${res.status}`);
  const data = (await res.json()).data ?? {};
  return { title: data.metadata?.title ?? url, text: data.markdown ?? '' };
}

async function viaFetch(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ResearchAgent/1.0)', Accept: 'text/html,text/plain' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (!/text\/|html|xml/i.test(type)) throw new Error(`unsupported content type ${type}`);
  return htmlToText((await res.text()).slice(0, 2_000_000));
}

/** Returns {url,title,text}. Throws on failure; callers skip the page. */
export async function readPage(url) {
  if (isDry()) return mockPage(url);
  checkUrl(url);
  const page = process.env.FIRECRAWL_API_KEY ? await viaFirecrawl(url) : await viaFetch(url);
  const text = page.text.slice(0, LIMITS.pageChars);
  if (text.length < 200) throw new Error('page had almost no readable text');
  return { url, title: page.title || url, text };
}

/** Run fn over items with at most `limit` running at once. Never throws: returns allSettled-style results. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: 'fulfilled', value: await fn(items[i], i) };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
