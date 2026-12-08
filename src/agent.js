// Orchestrator: runs steps 2-6 and emits progress events. No outside services of its own.
import { plan } from './planner.js';
import { search } from './search.js';
import { readPage, mapLimit } from './reader.js';
import { takeNotes } from './notes.js';
import { rankFacts } from './ranker.js';
import { verifyFacts } from './verify.js';
import { writeReport } from './writer.js';
import { exportReport } from './exporter.js';
import { explainError } from './llm.js';
import { LIMITS, isDry } from './config.js';

/**
 * runResearch({question, depth, emit})
 * emit(event): {type:'step', message} | {type:'token', text} | {type:'done', ...} | {type:'error', message}
 */
export async function runResearch({ question, depth = 'quick', emit = () => {} }) {
  const step = (message) => emit({ type: 'step', message });
  const warnings = [];
  const warn = (m) => {
    warnings.push(m);
    emit({ type: 'step', message: `⚠ ${m}` });
  };

  try {
    if (isDry()) step('DRY RUN: using fake data, no API keys needed');

    // 2. Plan
    step('Planning…');
    const subQuestions = await plan(question, depth === 'deep' ? 5 : 3);
    step(`Plan ready: ${subQuestions.length} sub-questions`);
    subQuestions.forEach((q, i) => step(`  ${i + 1}. ${q}`));

    // 3a. Search (all sub-questions at once)
    const searched = await Promise.allSettled(
      subQuestions.map(async (q) => {
        step(`Searching: ${q}`);
        return { q, hits: await search(q) };
      }),
    );
    const perQuestion = [];
    searched.forEach((r, i) => {
      if (r.status === 'fulfilled') perQuestion.push(r.value);
      else warn(`Search failed for "${subQuestions[i]}": ${explainError(r.reason)}`);
    });
    if (!perQuestion.length) throw new Error('All searches failed, so there is nothing to read.');

    // 3b. Read pages (each URL once, at most 4 at a time)
    const titles = new Map();
    const urls = [...new Set(perQuestion.flatMap((p) => p.hits.map((h) => h.url)))];
    perQuestion.forEach((p) => p.hits.forEach((h) => titles.set(h.url, h.title)));
    step(`Reading ${urls.length} pages`);
    const pageResults = await mapLimit(urls, LIMITS.maxParallelPages, readPage);
    const pages = new Map();
    pageResults.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        pages.set(urls[i], r.value);
        if (r.value.title && r.value.title !== urls[i]) titles.set(urls[i], r.value.title);
      } else warn(`Skipped ${urls[i]}: ${r.reason?.message ?? r.reason}`);
    });
    step(`Read ${pages.size} of ${urls.length} pages`);
    if (!pages.size) throw new Error('No pages could be read.');

    // 3c. Notes (one helper per sub-question, in parallel)
    step('Taking notes…');
    const noteResults = await Promise.allSettled(
      perQuestion.map(({ q, hits }) =>
        takeNotes(q, hits.map((h) => pages.get(h.url)).filter(Boolean)),
      ),
    );
    const allFacts = [];
    noteResults.forEach((r, i) => {
      if (r.status === 'fulfilled') allFacts.push(...r.value);
      else warn(`Notes failed for "${perQuestion[i].q}": ${explainError(r.reason)}`);
    });
    if (!allFacts.length) throw new Error('No facts were extracted from the pages.');

    // 4. Rank
    step(`Ranking ${allFacts.length} facts`);
    const ranked = await rankFacts(question, allFacts);
    step(`Kept ${ranked.length} facts`);

    // 4b. Verify each fact against the page it came from
    step(`Verifying ${ranked.length} facts against their pages…`);
    const { kept, dropped, failedUrls } = await verifyFacts(ranked, pages);
    if (failedUrls.length) warn(`Could not verify facts from ${failedUrls.length} page(s); kept them unchecked`);
    if (dropped.length) step(`Dropped ${dropped.length} fact(s) the page does not support`);
    let facts = kept;
    if (!facts.length) {
      warn('Verification removed every fact; using the unverified facts instead');
      facts = ranked;
    }

    // 5. Write
    step('Writing report…');
    const { markdown, sources, badCitations, citedCount } = await writeReport({
      question,
      facts,
      titles,
      onToken: (text) => emit({ type: 'token', text }),
    });
    if (badCitations.length) warn(`Report cites numbers with no matching source: ${badCitations.join(', ')}`);

    // 6. Export
    step('Saving files…');
    const files = await exportReport({ question, markdown });
    const stats = { subQuestions: subQuestions.length, pagesRead: pages.size, facts: facts.length, factsDropped: dropped.length, sources: sources.length, citedSources: citedCount };
    step('Done');
    emit({ type: 'done', files, markdown, stats, warnings });
    return { files, markdown, stats, warnings };
  } catch (err) {
    const message = explainError(err);
    emit({ type: 'error', message });
    throw err;
  }
}
