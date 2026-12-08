// Offline tests (no keys, no network): run with `npm test`.
process.env.DRY_RUN = '1';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { htmlToText, checkUrl, mapLimit } from '../src/reader.js';
import { buildSources } from '../src/writer.js';
import { renderMarkdown, REPORTS_DIR } from '../src/exporter.js';
import { rankFacts } from '../src/ranker.js';
import { verifyFacts } from '../src/verify.js';
import { takeNotes } from '../src/notes.js';
import { provider } from '../src/llm.js';
import { runResearch } from '../src/agent.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('htmlToText strips scripts, head and tags, and decodes entities', () => {
  const { title, text } = htmlToText('<html><head><title>T</title></head><body><script>x()</script><p>Hello &amp; bye</p><nav>menu</nav></body></html>');
  assert.equal(title, 'T');
  assert.equal(text, 'Hello & bye');
});

test('checkUrl blocks non-http and private addresses, allows public https', () => {
  for (const bad of ['file:///etc/passwd', 'ftp://a.com/x', 'http://localhost:3000', 'http://127.0.0.1/', 'http://10.0.0.5/', 'http://192.168.1.2/', 'http://172.16.0.1/', 'http://169.254.169.254/']) {
    assert.throws(() => checkUrl(bad), undefined, bad);
  }
  assert.doesNotThrow(() => checkUrl('https://example.com/page'));
});

test('mapLimit never runs more than the limit at once and reports failures without throwing', async () => {
  let running = 0;
  let peak = 0;
  const res = await mapLimit([1, 2, 3, 4, 5, 6, 7, 8], 3, async (n) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 10));
    running--;
    if (n === 5) throw new Error('boom');
    return n * 2;
  });
  assert.ok(peak <= 3, `peak was ${peak}`);
  assert.equal(res.length, 8);
  assert.equal(res[4].status, 'rejected');
  assert.deepEqual(res.filter((r) => r.status === 'fulfilled').map((r) => r.value), [2, 4, 6, 8, 12, 14, 16]);
});

test('buildSources numbers each distinct URL once, in order', () => {
  const facts = [{ fact: 'a', url: 'https://x/1' }, { fact: 'b', url: 'https://x/2' }, { fact: 'c', url: 'https://x/1' }];
  const { sources, numbered } = buildSources(facts, new Map([['https://x/1', 'One']]));
  assert.deepEqual(sources.map((s) => [s.n, s.title]), [[1, 'One'], [2, 'https://x/2']]);
  assert.deepEqual(numbered.map((f) => f.n), [1, 2, 1]);
});

test('renderMarkdown escapes raw HTML and drops non-http links', () => {
  // Raw HTML (block or inline) must come out as escaped, inert text.
  for (const raw of ['<script>alert(1)</script>', 'hi <img src=x onerror=alert(1)> there', 'a <a href="javascript:alert(1)">z</a>']) {
    const out = renderMarkdown(raw);
    assert.ok(!/<(script|img|a)\b/i.test(out), `unescaped tag in: ${out}`);
  }
  // Markdown links: javascript: dropped (text kept), https kept with safe attributes. Images are never rendered.
  const html = renderMarkdown('see [bad](javascript:alert(1)) and [ok](https://a.com) and ![i](https://a.com/x.png)');
  assert.ok(!html.toLowerCase().includes('javascript:'));
  assert.ok(html.includes('href="https://a.com"'));
  assert.ok(html.includes('rel="noopener noreferrer"'));
  assert.ok(!html.includes('<img'));
});

test('rankFacts removes exact repeats and keeps at most 25, best first', async () => {
  const facts = Array.from({ length: 60 }, (_, i) => ({ fact: `fact number ${i % 50}`, url: `https://x/${i}` }));
  const ranked = await rankFacts('q', facts);
  assert.ok(ranked.length <= 25);
  assert.equal(new Set(ranked.map((f) => f.fact)).size, ranked.length);
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].score >= ranked[i].score);
});

test('takeNotes only returns facts whose url was one of the pages it was given', async () => {
  const pages = [{ url: 'https://a.example.org/1', title: 't', text: 'x' }];
  const facts = await takeNotes('q', pages);
  assert.ok(facts.length > 0);
  assert.ok(facts.every((f) => f.url === 'https://a.example.org/1'));
  assert.deepEqual(await takeNotes('q', []), []);
});

test('verifyFacts drops unsupported facts, keeps the rest in ranked order, keeps facts with no page text', async () => {
  const pages = new Map([['https://a/1', { text: 'page' }]]);
  const facts = [
    { fact: 'Made-up fact A1', url: 'https://a/1' },
    { fact: 'Made-up fact B3', url: 'https://a/1' },
    { fact: 'Made-up fact C', url: 'https://a/2' }, // no page text: cannot be checked, so kept
  ];
  const { kept, dropped, failedUrls } = await verifyFacts(facts, pages);
  assert.deepEqual(dropped.map((f) => f.fact), ['Made-up fact B3']);
  assert.deepEqual(kept.map((f) => f.fact), ['Made-up fact A1', 'Made-up fact C']);
  assert.deepEqual(failedUrls, []);
});

test('provider picks Anthropic, then OpenRouter, then Gemini, and honours LLM_PROVIDER', () => {
  const keys = ['LLM_PROVIDER', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    keys.forEach((k) => delete process.env[k]);
    process.env.GEMINI_API_KEY = 'x';
    assert.equal(provider(), 'gemini');
    process.env.OPENROUTER_API_KEY = 'x';
    assert.equal(provider(), 'openrouter');
    process.env.ANTHROPIC_API_KEY = 'x';
    assert.equal(provider(), 'claude');
    process.env.LLM_PROVIDER = 'gemini';
    assert.equal(provider(), 'gemini');
  } finally {
    keys.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
  }
});

test('full dry run: plan to export, bad page skipped, citations all match the Sources list', async () => {
  const events = [];
  const out = await runResearch({ question: 'unit test topic', depth: 'deep', emit: (e) => events.push(e) });
  try {
    assert.equal(out.stats.subQuestions, 5);
    assert.ok(out.stats.pagesRead >= 1);
    assert.ok(out.warnings.some((w) => w.startsWith('Skipped')), 'bad page should be logged and skipped');
    assert.ok(out.stats.factsDropped >= 0);
    const [body, sources] = out.markdown.split('## Sources');
    const count = (sources.match(/^\d+\./gm) ?? []).length;
    const cited = [...body.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    assert.ok(count >= 1 && cited.length >= 1);
    assert.ok(cited.every((n) => n >= 1 && n <= count), 'every [n] must exist in Sources');
    for (const f of Object.values(out.files)) assert.ok((await fs.stat(path.join(REPORTS_DIR, f))).size > 0, f);
    assert.equal(events.at(-1).type, 'done');
  } finally {
    await Promise.all(Object.values(out.files).map((f) => fs.rm(path.join(REPORTS_DIR, f), { force: true })));
  }
});

test('server: POST /api/research then SSE stream ends with a done event; bad input is rejected', async () => {
  const port = 3917;
  const server = spawn(process.execPath, ['src/server.js', '--dry'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  let files;
  try {
    for (let i = 0; i < 50; i++) {
      try { await fetch(`${base}/api/config`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    const bad = await fetch(`${base}/api/research`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'x' }) });
    assert.equal(bad.status, 400);
    const { id } = await (await fetch(`${base}/api/research`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'server test topic' }) })).json();
    const sse = await (await fetch(`${base}/api/research/${id}/events`)).text();
    const events = [...sse.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]));
    const done = events.at(-1);
    assert.equal(done.type, 'done');
    files = done.files;
    assert.ok(done.html.includes('<h1'));
    assert.equal((await fetch(`${base}/reports/${files.md}`)).status, 200);
    assert.equal((await fetch(`${base}/reports/..%2Fpackage.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/research/nope/events`)).status, 404);
  } finally {
    server.kill();
    if (files) await Promise.all(Object.values(files).map((f) => fs.rm(path.join(REPORTS_DIR, f), { force: true })));
  }
});
