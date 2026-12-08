// Picks the AI provider. LLM_PROVIDER=claude|openrouter|gemini, or auto by which key is in .env
// (order: Anthropic, OpenRouter, Gemini).
import * as claude from './claude.js';
import * as gemini from './gemini.js';
import * as openrouter from './openrouter.js';

export function provider() {
  const forced = (process.env.LLM_PROVIDER || '').toLowerCase();
  if (['claude', 'openrouter', 'gemini'].includes(forced)) return forced;
  if (process.env.ANTHROPIC_API_KEY) return 'claude';
  if (process.env.OPENROUTER_API_KEY) return 'openrouter';
  if (process.env.GEMINI_API_KEY) return 'gemini';
  return 'claude'; // may still work through `ant auth login`
}

const impl = () => ({ claude, openrouter, gemini })[provider()];

export const askJson = (opts) => impl().askJson(opts);
export const writeText = (opts) => impl().writeText(opts);

export function explainError(err) {
  const p = provider();
  if (p === 'gemini') return gemini.explainGeminiError(err);
  if (p === 'openrouter') return openrouter.explainRouterError(err);
  return claude.explainError(err);
}
