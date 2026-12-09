// Offline tests for relevance selection and source reliability.
process.env.DRY_RUN = '1';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectRelevant, chunkText } from '../src/select.js';
import { classifyUrl, rateSources, pickSources, WEIGHT } from '../src/sources.js';
import { buildSources } from '../src/writer.js';
import { rankFacts } from '../src/ranker.js';

function ratingsFor(hits) {
  const m = new Map();
  for (const h of hits) {
    const t = classifyUrl(h.url) ?? 'other';
    m.set(h.url, { type: t, weight: WEIGHT[t] });
  }
  return m;
}

test('selectRelevant returns short text unchanged', () => {
  assert.equal(selectRelevant('short text', 'anything', 8000), 'short text');
});

test('selectRelevant finds relevant passages deep in a long page, within budget, in original order', () => {
  const filler = (n) => Array.from({ length: 200 }, (_, i) => `Filler paragraph ${n}-${i} about unrelated gardening and weather topics.`).join('\n');
  const needle1 = 'The Indian tea market was valued at 12.5 billion dollars in 2025 with growth of 4.8 percent.';
  const needle2 = 'Direct-to-consumer tea brands reached 152 companies in India.';
  const text = [filler(1), needle1, filler(2), needle2, filler(3)].join('\n');
  assert.ok(text.length > 20000);
  const sel = selectRelevant(text, 'Indian tea market value growth direct-to-consumer brands', 6000);
  assert.ok(sel.length <= 6200, `length ${sel.length}`);
  assert.ok(sel.includes(needle1) && sel.includes(needle2));
  assert.ok(sel.indexOf(needle1) < sel.indexOf(needle2));
  assert.ok(!text.slice(0, 6000).includes(needle1), 'a plain first-6000 cut would have missed it');
});

test('chunkText keeps all the text', () => {
  const text = Array.from({ length: 100 }, (_, i) => `line number ${i} with some words in it`).join('\n');
  const chunks = chunkText(text, 500);
  assert.equal(chunks.join('\n'), text);
});

test('classifyUrl recognises source kinds; unknown hosts are null', () => {
  const cases = {
    'https://www.rbi.org.in/Scripts/x.aspx': 'official',
    'https://www.meity.gov.in/page': 'official',
    'https://pubmed.ncbi.nlm.nih.gov/123/': 'academic',
    'https://www.reuters.com/a': 'news',
    'https://www.facebook.com/p/1': 'social',
    'https://www.youtube.com/watch?v=1': 'social',
    'https://random-company.example/page': null,
  };
  for (const [url, want] of Object.entries(cases)) assert.equal(classifyUrl(url), want, url);
});

test('rateSources gives unknown hosts "other" without an AI call in dry mode', async () => {
  const r = await rateSources([{ url: 'https://a.example/1', title: 't' }, { url: 'https://www.reuters.com/x', title: 't' }]);
  assert.equal(r.get('https://a.example/1').type, 'other');
  assert.equal(r.get('https://www.reuters.com/x').type, 'news');
});

test('pickSources prefers reliable sources and drops social posts when enough others exist', () => {
  const hit = (u) => ({ url: u, title: u });
  const hits = [hit('https://facebook.com/a'), hit('https://x1.example/c'), hit('https://www.rbi.org.in/d'), hit('https://x2.example/e'), hit('https://www.reuters.com/f')];
  const picked = pickSources(hits, ratingsFor(hits), 3).map((h) => h.url);
  assert.deepEqual(picked, ['https://www.rbi.org.in/d', 'https://www.reuters.com/f', 'https://x1.example/c']);
  const few = [hit('https://facebook.com/a'), hit('https://www.youtube.com/b')];
  assert.equal(pickSources(few, ratingsFor(few), 5).length, 2);
});

test('rankFacts scores with a reliability adjustment', async () => {
  const facts = Array.from({ length: 6 }, (_, i) => ({ fact: `distinct fact number ${i}`, url: `https://x/${i}`, reliability: i % 2 ? 10 : 3 }));
  const ranked = await rankFacts('q', facts);
  assert.ok(ranked.length > 0);
  for (const f of ranked) assert.ok(Math.abs(f.score - (f.relevance + (f.reliability - 5) * 0.4)) < 1e-9);
});

test('buildSources carries source types through', () => {
  const out = buildSources([{ fact: 'a', url: 'https://x/1', sourceType: 'official' }, { fact: 'b', url: 'https://x/2', sourceType: 'vendor' }]);
  const list = out.sources ?? out;
  assert.deepEqual(list.map((s) => s.type), ['official', 'vendor']);
});

import { groundReport, citedSentences } from '../src/ground.js';

test('citedSentences finds cited sentences and skips headings and short fragments', () => {
  const body = '# Title\n\nSolid-state cells are projected to reach niche volumes in 2026 [1]. Short [2].\n- Lithium-ion remains cheaper per kWh than the alternatives [2][3].';
  const s = citedSentences(body);
  assert.equal(s.length, 2);
  assert.deepEqual(s[1].cites, [2, 3]);
});

test('groundReport fixes partial sentences, drops unsupported ones, keeps supported ones, leaves Sources alone', async () => {
  const markdown = [
    '# Report', '',
    'Chery is conducting pilot tests of solid-state cells in 2026 [1].',
    'The market will certainly double by next year according to the page [1].',
    'Lithium-ion batteries remain cheaper per kilowatt hour today [1].', '',
    '## Sources', '', '1. [x](https://x.example/1)', '',
  ].join('\n');
  const check = async ({ group }) => ({
    items: group.map((g, id) =>
      g.sentence.startsWith('Chery') ? { id, verdict: 'partial', fix: 'Chery is preparing pilot tests of solid-state cells in 2026 [1].' }
      : g.sentence.startsWith('The market') ? { id, verdict: 'unsupported', fix: '' }
      : { id, verdict: 'supported', fix: '' }),
  });
  const r = await groundReport({ markdown, sources: [{ n: 1, url: 'https://x.example/1' }], pages: new Map([['https://x.example/1', { text: 'page' }]]), check });
  assert.equal(r.fixed, 1);
  assert.equal(r.dropped, 1);
  assert.ok(r.markdown.includes('preparing pilot tests'));
  assert.ok(!r.markdown.includes('certainly double'));
  assert.ok(r.markdown.includes('remain cheaper'));
  assert.ok(r.markdown.includes('## Sources') && r.markdown.includes('https://x.example/1'));
});

test('groundReport fails open when the check throws', async () => {
  const markdown = 'Solid-state cells are projected to reach niche volumes in 2026 [1].\n\n## Sources\n\n1. x\n';
  const r = await groundReport({ markdown, sources: [{ n: 1, url: 'u' }], pages: new Map([['u', { text: 't' }]]), check: async () => { throw new Error('boom'); } });
  assert.equal(r.failed, 1);
  assert.equal(r.markdown, markdown);
});
