// Box 3b: turn a URL into clean page text (Firecrawl if a key is set, else plain fetch).
import { extractText, getDocumentProxy } from 'unpdf';
import { isDry, LIMITS } from './config.js';
import { mockPage } from './mocks.js';

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$)/i;

export function checkUrl(url) {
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
  if (/pdf/i.test(type) || /\.pdf($|\?)/i.test(url)) return viaPdf(res, url);
  if (!/text\/|html|xml/i.test(type)) throw new Error(`unsupported content type ${type}`);
  return htmlToText((await res.text()).slice(0, 2_000_000));
}

const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_PDF_PAGES = 80; // text is chosen per question later (select.js), so read deep; still bounded for speed

async function viaPdf(res, url) {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_PDF_BYTES) throw new Error('PDF is too large (over 20 MB)');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_PDF_BYTES) throw new Error('PDF is too large (over 20 MB)');
  const pdf = await getDocumentProxy(bytes);
  const pages = Math.min(pdf.numPages, MAX_PDF_PAGES);
  const { text } = await extractText(pdf, {
    mergePages: true,
    pages: Array.from({ length: pages }, (_, i) => i + 1),
  });
  const meta = await pdf.getMetadata().catch(() => null);
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || url);
  // Drop short lines that repeat across pages (running headers/footers) so they don't eat the text budget.
  const lines = text.replace(/[ \t]+/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean);
  const counts = new Map();
  for (const l of lines) counts.set(l, (counts.get(l) ?? 0) + 1);
  const seen = new Set();
  const kept = lines.filter((l) => {
    if (l.length < 120 && counts.get(l) > 2) return false;
    if (seen.has(l)) return false;
    seen.add(l);
    return true;
  });
  return {
    title: meta?.info?.Title?.trim() || name,
    text: kept.join('\n'),
    note: pdf.numPages > pages ? `first ${pages} of ${pdf.numPages} pages` : undefined,
  };
}

/** Returns {url,title,text}. Throws on failure; callers skip the page. */
export async function readPage(url, { maxChars = LIMITS.pageStoreChars } = {}) {
  if (isDry()) return mockPage(url);
  checkUrl(url);
  const page = process.env.FIRECRAWL_API_KEY ? await viaFirecrawl(url) : await viaFetch(url);
  const text = page.text.slice(0, maxChars);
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
