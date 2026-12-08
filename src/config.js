// Shared settings. DRY_RUN is read lazily so `--dry` flags can set it before use.
export const MODEL = 'claude-opus-5-5';
export const isDry = () => process.env.DRY_RUN === '1';

export const LIMITS = {
  pageChars: 8000, // trim each page to this many characters
  linksPerQuestion: 5,
  maxParallelPages: 4,
  keepFacts: 25,
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
