// OpenRouter backend (OpenAI-compatible API; can route to Gemini, Claude and others).
// Same two functions as claude.js: askJson and writeText.
import OpenAI from 'openai';
import { z } from 'zod';
import { sleep } from './config.js';

let client;
const getClient = () =>
  (client ??= new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY, baseURL: 'https://openrouter.ai/api/v1' }));
export const routerModel = () => process.env.OPENROUTER_MODEL || 'google/gemini-3.7-flash';

export function explainRouterError(err) {
  if (err instanceof OpenAI.AuthenticationError) return 'OpenRouter rejected the key (check OPENROUTER_API_KEY in .env).';
  if (err instanceof OpenAI.RateLimitError) return 'OpenRouter rate limit hit; try again in a minute.';
  if (err instanceof OpenAI.APIError) return `OpenRouter API error ${err.status}: ${err.message}`;
  return err?.message ?? String(err);
}

async function withRetry(run) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const retriable = err instanceof OpenAI.RateLimitError || (err instanceof OpenAI.APIError && err.status === 503);
      if (!retriable || attempt >= 4) throw err;
      await sleep(4000 * 2 ** attempt);
    }
  }
}

export async function askJson({ system, user, schema, maxTokens = 16000, model }) {
  const res = await withRetry(() =>
    getClient().chat.completions.create({
      model: model || routerModel(), // `model` lets the accuracy eval use a different judge model
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'result', strict: true, schema: z.toJSONSchema(schema) },
      },
    }),
  );
  const text = res.choices?.[0]?.message?.content ?? '';
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('The model returned unreadable JSON.');
  }
  return schema.parse(data);
}

export async function writeText({ system, user, maxTokens = 32000, onToken }) {
  return withRetry(async () => {
    const stream = await getClient().chat.completions.create({
      model: routerModel(),
      max_tokens: maxTokens,
      stream: true,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    });
    let text = '';
    for await (const chunk of stream) {
      const piece = chunk.choices?.[0]?.delta?.content ?? '';
      if (piece) {
        text += piece;
        onToken?.(piece);
      }
    }
    if (!text.trim()) throw new Error('The model returned an empty report.');
    return text;
  });
}
