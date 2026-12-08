// Gemini backend (free-tier friendly). Same two functions as claude.js: askJson and writeText.
import { GoogleGenAI, ApiError } from '@google/genai';
import { z } from 'zod';
import { sleep } from './config.js';

let ai;
const getAi = () => (ai ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));
export const geminiModel = () => process.env.GEMINI_MODEL || 'gemini-2.5-flash';

export class GeminiBlockedError extends Error {}

export function explainGeminiError(err) {
  if (err instanceof GeminiBlockedError) return err.message;
  if (err instanceof ApiError) {
    if (err.status === 400 || err.status === 403) return `Gemini rejected the request or key (HTTP ${err.status}): ${err.message}`;
    if (err.status === 429) return 'Gemini rate limit hit (free tier is slow); try again in a minute.';
    return `Gemini API error ${err.status}: ${err.message}`;
  }
  return err?.message ?? String(err);
}

// Free tier allows few requests per minute: retry rate-limit errors a few times.
async function withRetry(run) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const retriable = err instanceof ApiError && (err.status === 429 || err.status === 503);
      if (!retriable || attempt >= 4) throw err;
      await sleep(5000 * 2 ** attempt);
    }
  }
}

function checkBlocked(res) {
  const reason = res.promptFeedback?.blockReason;
  const finish = res.candidates?.[0]?.finishReason;
  if (reason || finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT') {
    throw new GeminiBlockedError(`Gemini declined this request (${reason ?? finish}).`);
  }
}

export async function askJson({ system, user, schema, maxTokens = 16000 }) {
  const res = await withRetry(() =>
    getAi().models.generateContent({
      model: geminiModel(),
      contents: user,
      config: {
        systemInstruction: system,
        responseMimeType: 'application/json',
        responseJsonSchema: z.toJSONSchema(schema),
        maxOutputTokens: maxTokens,
      },
    }),
  );
  checkBlocked(res);
  let data;
  try {
    data = JSON.parse(res.text ?? '');
  } catch {
    throw new Error('Gemini returned unreadable JSON.');
  }
  return schema.parse(data);
}

export async function writeText({ system, user, maxTokens = 32000, onToken }) {
  return withRetry(async () => {
    const stream = await getAi().models.generateContentStream({
      model: geminiModel(),
      contents: user,
      config: { systemInstruction: system, maxOutputTokens: maxTokens },
    });
    let text = '';
    for await (const chunk of stream) {
      checkBlocked(chunk);
      const piece = chunk.text ?? '';
      if (piece) {
        text += piece;
        onToken?.(piece);
      }
    }
    if (!text.trim()) throw new Error('Gemini returned an empty report.');
    return text;
  });
}
