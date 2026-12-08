// Box 1: Express server. POST starts a run, SSE streams progress, /reports serves downloads.
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runResearch } from './agent.js';
import { renderMarkdown, REPORTS_DIR } from './exporter.js';
import { isDry } from './config.js';

if (process.argv.includes('--dry')) process.env.DRY_RUN = '1';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(here, '..', 'public')));

const runs = new Map(); // id -> { events: [], listeners: Set<res>, finished: bool }
const MAX_RUNNING = 3;

app.get('/api/config', (_req, res) => res.json({ dry: isDry() }));

app.post('/api/research', (req, res) => {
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

const port = Number(process.env.PORT) || 3000;
// Local tool that spends your API credits: listen on this machine only.
app.listen(port, '127.0.0.1', () => {
  console.log(`Research agent running at http://localhost:${port}${isDry() ? '  (DRY RUN: fake data)' : ''}`);
});
