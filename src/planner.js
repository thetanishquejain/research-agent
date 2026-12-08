// Box 2: break the big question into small ones.
import { z } from 'zod';
import { askJson } from './claude.js';
import { isDry } from './config.js';
import { mockPlan } from './mocks.js';

const Plan = z.object({ questions: z.array(z.string()) });

export async function plan(question, n = 3) {
  if (isDry()) return (await mockPlan(question, n)).questions;
  const out = await askJson({
    system:
      'You are a research planner. Break the user\'s research topic into distinct, specific sub-questions ' +
      'that together cover it well (market size, players, customers, economics, risks, recent developments as relevant). ' +
      'Each sub-question must be answerable by web search and stand on its own. Return JSON only.',
    user: `Topic: ${question}\n\nReturn exactly ${n} sub-questions.`,
    schema: Plan,
    effort: 'high',
  });
  const qs = out.questions.map((q) => q.trim()).filter(Boolean).slice(0, n);
  if (!qs.length) throw new Error('Planner returned no questions.');
  return qs;
}
