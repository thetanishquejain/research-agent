// Box 1: Express server. POST starts a run, SSE streams progress, /reports serves downloads.
import express from 'express';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runResearch } from './agent.js';
import { renderMarkdown, REPORTS_DIR } from './exporter.js';
import { isDry } from './config.js';
import { provider } from './llm.js';

if (process.argv.includes('--dry')) process.env.DRY_RUN = '1';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(here, '..', 'public')));

const runs = new Map(); // id -> { events: [], listeners: Set<res>, finished: bool }
const MAX_RUNNING = 3;
let streaming = 0; // runs in progress on the streaming endpoint (per server instance)

// Access control: a public deployment would let strangers spend your API credits. On Vercel real runs stay locked
// until ACCESS_CODE is set; anywhere else the code is optional.
const ACCESS_CODE = process.env.ACCESS_CODE || '';
const locked = () => process.env.LOCK_UNTIL_CODE === '1' && !isDry() && !!process.env.VERCEL && !ACCESS_CODE; // opt-in lock; open by default
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
function allowed(req, res) {
  if (locked()) {
    res.status(503).json({ error: 'This deployment is locked: set the ACCESS_CODE environment variable in Vercel (and your API keys), then redeploy.' });
    return false;
  }
  if (ACCESS_CODE && !crypto.timingSafeEqual(sha(req.get('x-access-code') ?? ''), sha(ACCESS_CODE))) {
    res.status(401).json({ error: 'Wrong or missing access code.' });
    return false;
  }
  return true;
}

// `setup` says only whether each key is present (never its value), to make a missing deploy variable easy to spot.
app.get('/api/config', (_req, res) =>
  res.json({
    dry: isDry(), needsCode: !!ACCESS_CODE, locked: locked(),
    setup: { provider: provider(), llmKey: !!(process.env.ANTHROPIC_API_KEY || process.env.OPENROUTER_API_KEY || process.env.GEMINI_API_KEY), searchKey: !!process.env.TAVILY_API_KEY },
  }));

// One request that streams its own progress (works on serverless, where a second request may hit another instance).
app.post('/api/research/stream', async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  const depth = req.body?.depth === 'deep' ? 'deep' : 'quick';
  if (!allowed(req, res)) return;
  if (question.length < 3 || question.length > 500) return res.status(400).json({ error: 'Question must be 3 to 500 characters.' });
  if (!isDry() && process.env.VERCEL && !(process.env.ANTHROPIC_API_KEY || process.env.OPENROUTER_API_KEY || process.env.GEMINI_API_KEY)) {
    return res.status(503).json({ error: 'No AI key reached this deployment. In Vercel add OPENROUTER_API_KEY (or GEMINI_API_KEY) as a non-empty value for Production, then redeploy.' });
  }
  if (streaming >= MAX_RUNNING) return res.status(429).json({ error: 'Busy: too many research runs in progress. Try again in a minute.' });
  streaming++;
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  try {
    await runResearch({
      question,
      depth,
      emit: (e) => {
        if (e.type === 'token') return;
        if (e.type === 'done') {
          const docx = fsSync.readFileSync(path.join(REPORTS_DIR, e.files.docx));
          return send({ type: 'done', files: e.files, stats: e.stats, warnings: e.warnings, markdown: e.markdown, html: renderMarkdown(e.markdown), docxBase64: docx.toString('base64') });
        }
        send(e);
      },
    });
  } catch {
    // the error event was already sent
  } finally {
    streaming--;
  }
  res.end();
});

app.post('/api/research', (req, res) => {
  if (!allowed(req, res)) return;
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  const depth = req.body?.depth === 'deep' ? 'deep' : 'quick';
  if (question.length < 3 || question.length > 500) {
    return res.status(400).json({ error: 'Question must be 3 to 500 characters.' });
  }
  if ([...runs.values()].filter((r) => !r.finished).length >= MAX_RUNNING) {
    return res.status(429).json({ error: 'Too many runs in progress; wait for one to finish.' });
  }

  const id = crypto.randomUUID();
  const run = { events: [], listeners: new Set(), finished: false };
  runs.set(id, run);

  const push = (event) => {
    run.events.push(event);
    for (const l of run.listeners) l.write(`data: ${JSON.stringify(event)}\n\n`);
    if (event.type === 'done' || event.type === 'error') {
      run.finished = true;
      for (const l of run.listeners) l.end();
      setTimeout(() => runs.delete(id), 60 * 60 * 1000).unref();
    }
  };

  // Tokens are not forwarded (the page shows steps, then the finished report).
  runResearch({
    question,
    depth,
    emit: (e) => {
      if (e.type === 'token') return;
      if (e.type === 'done') return push({ type: 'done', files: e.files, stats: e.stats, warnings: e.warnings, html: renderMarkdown(e.markdown) });
      push(e);
    },
  }).catch(() => {}); // the error event was already pushed

  res.json({ id });
});

app.get('/api/research/:id/events', (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) return res.status(404).json({ error: 'Unknown run id.' });
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  for (const e of run.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
  if (run.finished) return res.end();
  run.listeners.add(res);
  req.on('close', () => run.listeners.delete(res));
});

// Downloads. express.static refuses path traversal; only our own report files live here.
app.use('/reports', express.static(REPORTS_DIR, { dotfiles: 'deny', index: false }));

export default app; // Vercel imports this (api/index.js)

if (!process.env.VERCEL) {
  const port = Number(process.env.PORT) || 3000;
  // Locally this spends your API credits: listen on this machine only.
  app.listen(port, '127.0.0.1', () => {
    console.log(`Research agent running at http://localhost:${port}${isDry() ? '  (DRY RUN: fake data)' : ''}`);
  });
}
