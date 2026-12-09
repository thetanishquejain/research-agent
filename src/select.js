// Pick the parts of a long page that matter for a question, instead of always taking the first N characters.
// Plain keyword ranking (BM25), no AI call: fast, free and deterministic.

const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its of on or ' +
  'our over than that the their them then there these they this to was we were what when where which who why will with would you your about ' +
  'also more most other some such').split(' '));

const words = (s) => (s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'.%-]*/gu) ?? []).map((w) => w.replace(/^[.'-]+|[.'-]+$/g, ''));

/** Split text into chunks of roughly `size` characters, breaking at line ends so sentences stay together. */
export function chunkText(text, size = 1200) {
  const chunks = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if (cur && cur.length + line.length + 1 > size) {
      chunks.push(cur);
      cur = '';
    }
    // A single very long line (no newlines) is cut at sentence ends.
    if (line.length > size * 1.5) {
      for (const s of line.split(/(?<=[.!?])\s+/)) {
        if (cur && cur.length + s.length + 1 > size) {
          chunks.push(cur);
          cur = '';
        }
        cur += (cur ? ' ' : '') + s;
      }
    } else {
      cur += (cur ? '\n' : '') + line;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/**
 * selectRelevant(text, query, budget): returns at most ~budget characters made of the best-matching chunks,
 * kept in their original order and joined with "[...]". Short texts are returned unchanged.
 */
export function selectRelevant(text, query, budget = 8000) {
  if (text.length <= budget) return text;
  const chunks = chunkText(text);
  const terms = [...new Set(words(query).filter((w) => w.length > 2 && !STOP.has(w)))];
  if (!terms.length) return text.slice(0, budget);

  const docs = chunks.map((c) => words(c));
  const N = chunks.length;
  const avgLen = docs.reduce((a, d) => a + d.length, 0) / N || 1;
  const df = new Map();
  for (const t of terms) df.set(t, docs.filter((d) => d.includes(t)).length);

  const k1 = 1.4;
  const b = 0.75;
  const scored = chunks.map((c, i) => {
    const d = docs[i];
    const tf = new Map();
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    let score = 0;
    for (const t of terms) {
      const f = tf.get(t) ?? 0;
      if (!f) continue;
      const idf = Math.log((N - df.get(t) + 0.5) / (df.get(t) + 0.5) + 1);
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avgLen));
    }
    // Chunks with figures (percentages, currency, years) are usually where the facts are.
    if (/\d/.test(c) && /[%$€£₹]|\b(19|20)\d\d\b|\b(million|billion|crore|lakh)\b/i.test(c)) score *= 1.15;
    return { i, c, score };
  });

  const picked = [];
  let used = 0;
  for (const s of [...scored].sort((a, b) => b.score - a.score || a.i - b.i)) {
    if (s.score <= 0 && picked.length) break;
    if (used + s.c.length > budget && picked.length) continue;
    picked.push(s);
    used += s.c.length + 6;
    if (used >= budget) break;
  }
  return picked.sort((a, b) => a.i - b.i).map((s) => s.c).join('\n[...]\n').slice(0, budget + 200);
}
