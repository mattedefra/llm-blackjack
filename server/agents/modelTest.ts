// One quick play decision to see whether a model works at the table and how fast it is.
// Same hand as `npm run smoke`: hard 16 against a dealer king.

import { parseCard, parseCards } from '../engine/cards';
import { DEFAULT_RULES } from '../engine/rules';
import { Agent } from './agent';
import type { TableSnapshot } from './prompts';
import type { LLMProvider } from './provider';

/** Warm decisions slower than this make the table drag. */
export const SLOW_MS = 5000;

export interface ModelTestResult {
  model: string;
  ok: boolean;
  /** Warm latency (the second call), or the failed call's time. */
  ms: number;
  /** First call, which includes loading the model. */
  coldMs: number;
  slow: boolean;
  detail: string;
}

const hand = parseCards('10H 6C');
const up = parseCard('KS');
const snap: TableSnapshot = {
  rules: DEFAULT_RULES,
  handNumber: 1,
  shoe: { remaining: 290, total: 312 },
  dealerName: 'Marco',
  dealerCards: [up, null],
  seats: [{ seatNo: 1, name: 'Tester', isSelf: true, isHuman: false, chips: 950, bet: 50, insurance: 0, hands: [{ cards: hand, bet: 50, doubled: false, surrendered: false, fromSplit: false }] }],
  chat: [],
  myRecentResults: [],
};

export async function testModel(provider: LLMProvider, model: string, opts: { think?: boolean; timeoutMs?: number } = {}): Promise<ModelTestResult> {
  const agent = new Agent(
    { name: 'Tester', model, persona: 'A regular player.', chattiness: 1, role: 'player', think: opts.think ?? false },
    provider,
    { timeoutMs: opts.timeoutMs ?? 60_000 },
  );
  const legal = ['hit', 'stand', 'surrender'] as const;
  const cold = await agent.play(snap, 0, 1, [...legal], hand, up);
  if (cold.blunder) return { model, ok: false, ms: cold.ms, coldMs: cold.ms, slow: false, detail: cold.problem ?? 'no usable answer' };
  const warm = await agent.play(snap, 0, 1, [...legal], hand, up);
  if (warm.blunder) return { model, ok: false, ms: warm.ms, coldMs: cold.ms, slow: false, detail: warm.problem ?? 'no usable answer' };
  const slow = warm.ms > SLOW_MS;
  const secs = (warm.ms / 1000).toFixed(1);
  return {
    model,
    ok: true,
    ms: warm.ms,
    coldMs: cold.ms,
    slow,
    detail: slow ? `${secs}s per decision, the table will drag` : `${secs}s per decision (said ${warm.value})`,
  };
}
