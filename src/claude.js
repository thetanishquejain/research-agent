// The only file that talks to Claude. Everything else calls askJson() or writeText().
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { MODEL } from './config.js';

let client;
const getClient = () => (client ??= new Anthropic()); // reads ANTHROPIC_API_KEY or `ant auth login`

// Server-side refusal fallbacks (spec section 3). If the API/SDK rejects them we retry once without.
let fallbacksOn = true;
const fallbackParams = () =>
  fallbacksOn ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {};

export class RefusalError extends Error {}

/** Turn SDK errors into short, readable messages (typed checks, no string matching). */
export function explainError(err) {
  if (err instanceof Anthropic.AuthenticationError)
    return 'Claude rejected the API key (check ANTHROPIC_API_KEY in .env, or run `ant auth login`).';
  if (err instanceof Anthropic.RateLimitError) return 'Claude rate limit hit; try again in a minute.';
  if (err instanceof Anthropic.APIError) return `Claude API error ${err.status}: ${err.message}`;
  return err?.message ?? String(err);
}

async function withFallbackRetry(run) {
  try {
    return await run();
  } catch (err) {
    if (fallbacksOn && err instanceof Anthropic.BadRequestError) {
      fallbacksOn = false; // SDK/API doesn't accept fallbacks: drop them and note it in HOW_I_BUILT_IT.md
      console.warn('[claude] server-side fallbacks rejected; retrying without them');
      return await run();
    }
    throw err;
  }
}

function checkRefusal(msg) {
  if (msg.stop_reason === 'refusal') {
    const cat = msg.stop_details?.category ?? 'unknown';
    throw new RefusalError(`Claude declined this request (category: ${cat}).`);
  }
}

/** One call that must return JSON matching a zod schema (structured outputs). */
export async function askJson({ system, user, schema, effort = 'low', maxTokens = 16000 }) {
  const msg = await withFallbackRetry(() =>
    getClient().beta.messages.parse({
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort, format: zodOutputFormat(schema) },
      ...fallbackParams(),
    }),
  );
  checkRefusal(msg);
  if (!msg.parsed_output) throw new Error('Claude returned no structured output.');
  return msg.parsed_output;
}

/** Long streamed text (the report). onToken gets each piece as it arrives. */
export async function writeText({ system, user, effort = 'high', maxTokens = 64000, onToken }) {
  const msg = await withFallbackRetry(async () => {
    const stream = getClient().beta.messages.stream({
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort },
      ...fallbackParams(),
    });
    if (onToken) stream.on('text', onToken);
    return await stream.finalMessage();
  });
  checkRefusal(msg);
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
}
