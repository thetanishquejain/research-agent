// Shared settings. DRY_RUN is read lazily so `--dry` flags can set it before use.
export const MODEL = 'claude-opus-5-5';
export const isDry = () => process.env.DRY_RUN === '1';

export const LIMITS = {
  pageChars: 8000, // the part of a page sent to Claude/Gemini per question (best-matching chunks, see select.js)
  pageStoreChars: 120000, // how much of each page we keep in memory to choose those chunks from
  searchResults: 8, // candidates fetched per question...
  linksPerQuestion: 5, // ...of which the 5 most reliable are read (see sources.js)
  maxParallelPages: 4,
  keepFacts: 25,
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
