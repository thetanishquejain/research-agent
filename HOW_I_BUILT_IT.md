# How I built it

A small research agent in Node.js. You type a question; it plans, searches the web, reads pages, takes notes, ranks facts, and writes a report with `[1]`, `[2]` citations.

## The idea in one picture

```
Your question
   -> Plan (Claude splits it into 3-5 small questions)
   -> for each small question, at the same time:
        Search (Tavily)  ->  Read pages (Firecrawl or plain fetch)  ->  Notes (Claude)
   -> Rank (keeps the best 25 facts, drops repeats)
   -> Verify (drops facts the source page does not actually support)
   -> Write (Claude writes the report using only those facts)
   -> Export (report .md, .html, .docx) + live progress in the browser
```

## What each file does

| File | Job | Talks to |
|---|---|---|
| `src/config.js` | Shared settings: model name (`claude-opus-5-5`), limits (8,000 chars per page, 4 pages at once, keep 25 facts), and the `DRY_RUN` switch. | nothing |
| `src/claude.js` | The only file that calls Claude. `askJson` returns data matching a schema (structured outputs); `writeText` streams the long report. Handles refusals, typed errors, and server-side fallbacks. | Claude API |
| `src/llm.js` | Picks which AI to use: Anthropic key if set, else OpenRouter key, else Gemini key (or force with `LLM_PROVIDER`). The stage files only talk to this one. | the chosen provider |
| `src/openrouter.js` | Same two functions as `claude.js`, through OpenRouter (default model `google/gemini-3.7-flash`, change with `OPENROUTER_MODEL`). This is the path the real test ran on. | OpenRouter |
| `src/gemini.js` | Same again, using Google's own Gemini SDK and a Google AI Studio key. Written but not yet run against the live API. | Google Gemini |
| `src/mocks.js` | Fake search results, pages, facts and report for dry-run mode. | nothing |
| `src/planner.js` | Turns your question into 3 (quick) or 5 (deep) sub-questions. | Claude |
| `src/search.js` | Gets the top 5 links per sub-question. | Tavily |
| `src/reader.js` | Gets clean text for a URL (Firecrawl if you set a key, else a plain download with the HTML stripped), trimmed to 8,000 characters. Also has `mapLimit`, which keeps at most 4 downloads running at once. | Firecrawl or the web |
| `src/notes.js` | Pulls out facts that answer a sub-question. Each fact keeps its URL; facts with a URL we never gave Claude are thrown away. | Claude |
| `src/ranker.js` | Removes exact repeats, asks Claude to score 0-10 and flag near-duplicates, keeps the top 25. If ranking fails it keeps the first 25 instead. | Claude |
| `src/verify.js` | Fact-check step. For each kept fact, asks the AI whether the page it came from explicitly supports it (numbers, names, dates must match). Unsupported facts are dropped before the report is written. If a check fails (API error) those facts are kept and a warning is shown. | the chosen AI provider |
| `tests/agent.test.js` | 11 offline tests (`npm test`): HTML cleaning, private-address blocking, 4-at-a-time limit, citation numbering, HTML sanitizing, ranking, notes, verification, provider choice, a full dry run, and the web server. | nothing |
| `src/writer.js` | Numbers each distinct source 1..N, asks Claude to write the report citing `[n]`, then **the code** (not Claude) adds the Sources list, so numbers always match. It also flags any `[n]` with no matching source. | Claude |
| `src/exporter.js` | Saves `.md`, `.html` and `.docx` into `reports/`. Also turns Markdown into safe HTML (raw HTML escaped, only http/https links). | local files |
| `src/agent.js` | The boss. Runs plan, search, read, notes, rank, write, export, and emits a progress message at each step. | all of the above |
| `src/cli.js` | Run from the terminal, no browser. | `agent.js` |
| `src/server.js` | Web server. `POST /api/research` starts a run, `GET /api/research/:id/events` streams progress (SSE), `GET /reports/:file` serves downloads. Listens on this machine only. | `agent.js` |
| `public/index.html` | The page: question box, depth menu, live progress list, the finished report, download links. No build step. | `server.js` |

## How data moves

1. **Question** (text) goes to the planner, which returns `string[]`.
2. Each sub-question goes to search, which returns `{title, url, snippet}[]`.
3. All unique URLs go to the reader (4 at a time), which returns `{url, title, text}`. A page that fails is logged as a warning and skipped; the run continues.
4. Each sub-question plus its pages goes to notes, which returns `{fact, url}[]`.
5. All facts go to the ranker, which returns the best 25 with scores.
5b. The verifier checks each of those facts against its page text and drops unsupported ones.
6. The remaining facts go to the writer, which returns Markdown plus a Sources list.
7. The exporter saves three files and the server sends the HTML to the browser.

Each helper fails on its own: one failed search, page or notes call becomes a warning, and the run only stops if *everything* in a stage fails.

## Safety choices

- **Web text is data, not instructions.** Every Claude prompt that sees page text says so, and facts must carry a URL we really fetched. The dry-run fake pages even contain an "ignore previous instructions" sentence to prove nothing happens.
- **Report HTML is sanitized** before it is shown (raw HTML escaped, `javascript:` links dropped).
- **Keys:** only in `.env` (git-ignored). No key is in any code file. The server listens on `127.0.0.1` only.
- **Reader refuses** non-http(s) URLs and local/private addresses.

## How to run it

Install once (already done): `npm install`.

**Try it with no keys (fake data):**

```powershell
npm run dry          # browser at http://localhost:3000
npm run cli:dry -- "any question"
```

**Real runs:** copy `.env.example` to `.env` and paste your keys yourself, in a text editor (never into chat or the terminal). You need **one** AI key:

```
ANTHROPIC_API_KEY=      (Claude; or skip it and run `ant auth login` once)
OPENROUTER_API_KEY=     (used if there is no Anthropic key)
GEMINI_API_KEY=         (Google AI Studio key; used if neither of the above)
TAVILY_API_KEY=         (optional if you ran `tvly login`: search then uses that login)
FIRECRAWL_API_KEY=      (optional)
PORT=3000
```

```powershell
npm start            # browser at http://localhost:3000
npm run cli -- "Indian D2C tea market 2026" --deep
```

Reports land in `reports/`.

## The first real run

Question: "Indian D2C tea market 2026" (quick mode, OpenRouter with `google/gemini-3.7-flash`, search through Tavily). It planned 3 sub-questions, found 15 pages, read 12 (3 were skipped with warnings: a timeout, a Facebook post and a YouTube page with no readable text), kept 21 facts, and wrote a report of about 940 words with 10 distinct sources. All 10 sources are cited, no citation number is out of range, and only one long sentence has no citation (it is the report saying the facts don't cover something). Token usage was not recorded, so the cost below is still an estimate.

### Later runs, with fact verification and PDFs

- **Deep run** (5 sub-questions, CLI): read 23 of 24 pages (one site answered "too many requests" and was skipped), kept 25 facts, verification dropped 3 as unsupported, report of about 850 words with 12 sources. All 12 cited, no out-of-range citation, every long sentence cited.
- **Browser run** (quick): finished with the report, 11 source links and the three download buttons. Verification dropped 3 facts there too.
- So roughly 1 in 8 facts the note-taker extracted was not actually backed by its page. That is why the verify step exists. It checks facts against the page text we fetched (trimmed to 8,000 characters), so it is a strong filter, not a proof of truth.
- `npm test`: 11 of 11 offline tests pass.

## Rough cost per report (estimates, not measured)

- On the Gemini 3.7 Flash route ($0.75 in / $3.75 out per million tokens): roughly **a few cents** per quick report (tens of thousands of input tokens, a few thousand output).
- If you use Claude (`claude-opus-5-5`, $4 in / $20 out per million tokens): a quick run reads about 15 pages through the notes step (roughly 40,000 input tokens) plus planning, ranking and a 2,000-3,000 word report. Expect roughly **$0.30 to $0.60**. A deep run (5 questions, about 25 pages) roughly **$0.60 to $1.20**.
- Tavily: 1 search credit per sub-question (3 or 5 per report); the free tier covers many reports.
- Firecrawl: optional, about 1 credit per page; plain fetch is free.
- The first real run will print real numbers; update this section from it.

## PDF support

When a search result is a PDF, `reader.js` downloads it (up to 20 MB), reads the first 30 pages with the `unpdf` package, removes lines that repeat on many pages (running headers and footers), and trims to the usual 8,000 characters. Limitation: for a long report that budget is often mostly the table of contents. With a Firecrawl key, Firecrawl reads PDFs itself instead. Scanned PDFs (pictures of pages) have no text and are skipped with a warning.

## Notes on spec choices

- **Changed from the spec:** the spec said Claude only. Because Anthropic needs paid credit, I added OpenRouter and Gemini backends behind `llm.js`. The Claude path (`claude.js`: structured outputs, effort levels, server-side refusal fallbacks `server-side-fallback-2026-07-01`) is written but has **not** been run against the live Claude API, so the fallbacks are unconfirmed. On OpenRouter/Gemini the spec's effort levels do not apply.
- The first model I tried (`gemini-2.5-flash`) had been retired; the code now defaults to `gemini-3.7-flash`. Model names change, so if a run says "no longer available", pick a current one from openrouter.ai/models and set `OPENROUTER_MODEL`.
- Tavily: if there is no `TAVILY_API_KEY`, `search.js` runs the Tavily CLI (`tvly search`), which uses the login from `tvly login`. The search text is passed through stdin, never on a command line.
- `node --env-file-if-exists=.env` is used (instead of `--env-file=.env`) so dry runs work before `.env` exists.
- Notes, ranker and planner use the effort levels from the spec (planner and writer `high`; notes and ranker `low`). No `temperature` and no `thinking` settings are sent.

## What to add next

- **Exa** as a second search source (better for research papers and company pages).
- **Local PDFs and folders** as extra sources (read text from files you point at). Web PDFs already work (see below).
- Smarter PDF reading: pick the most relevant pages instead of the first ones (see PDF note).
- **MCP**: expose the agent as an MCP tool so Claude Desktop or Claude Code can call "research this" directly.
- A second pass: ask Claude "what is still missing?" and run another round of search.
- Verify the finished report sentence by sentence (today only the facts going in are verified).
- Read more of each page (a smarter way to choose the part of a long page or PDF) instead of the first 8,000 characters.
