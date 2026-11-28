// Score models on a fixed, seeded set of blackjack play decisions.
//
//   npm run eval                          every downloaded model (llama.cpp: npm run llm first)
//   npm run eval -- qwen3.5-4b gemma4-e4b only these
//   npm run eval -- --per 20 --seed 7     20 spots per category, another deal
//   npm run eval -- --backend ollama qwen3.5:9b
//
// Metrics:
//   agree    share of decisions matching basic strategy (the spec's deviation rate, inverted)
//   howlers  plays no sane player makes: standing on 11 or less, hitting/doubling hard 17+,
//            splitting tens or fives, surrendering a hand that isn't hard 15/16
//   valid    answered with a legal move on the first try (no retry needed)
//   blunders the fallback had to be used (two bad answers or a timeout)

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { type Card, type Rank, SUITS, cardToString, createRng } from '../server/engine/cards';
import { handValue, isPair } from '../server/engine/hand';
import { type Action, DEFAULT_RULES, legalActions } from '../server/engine/rules';
import { Agent } from '../server/agents/agent';
import { BOT_FACTORIES } from '../server/agents/mock';
import type { TableSnapshot } from '../server/agents/prompts';
import { BACKENDS, type Backend, backendHint, createProvider, defaultBackend } from '../server/agents/providers';
import { DATA_DIR } from '../server/config';
import { isDownloaded, loadModelRegistry } from '../server/models';
import { basicStrategyAction } from '../server/stats/basicStrategy';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    per: { type: 'string', default: '12' },
    seed: { type: 'string', default: '2026' },
    temperature: { type: 'string', default: '0.8' },
    timeout: { type: 'string', default: '60000' },
    concurrency: { type: 'string', default: '2' },
    backend: { type: 'string', default: defaultBackend() },
  },
});

// ---------------------------------------------------------------------------
// Scenarios

type Category = 'stiff' | 'double' | 'soft' | 'pair' | 'easy';
const CATEGORIES: Category[] = ['stiff', 'double', 'soft', 'pair', 'easy'];

interface Scenario {
  category: Category;
  cards: Card[];
  up: Card;
  legal: Action[];
  correct: Action;
}

const RANK_BY_VALUE: Record<number, Rank[]> = {
  1: ['A'], 2: ['2'], 3: ['3'], 4: ['4'], 5: ['5'], 6: ['6'], 7: ['7'], 8: ['8'], 9: ['9'], 10: ['10', 'J', 'Q', 'K'],
};

function makeScenarios(per: number, seed: number): Scenario[] {
  const rng = createRng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  const card = (v: number): Card => ({ rank: pick(RANK_BY_VALUE[v]!), suit: pick(SUITS) });
  const upcard = () => card(pick([2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 10, 10, 1]));
  const twoCardsHard = (total: number): [number, number] => {
    // Two non-ace, non-pair values summing to total.
    const options: [number, number][] = [];
    for (let a = 2; a <= 10; a++) {
      const b = total - a;
      if (b >= 2 && b <= 10 && a !== b && a < b) options.push([a, b]);
    }
    return pick(options);
  };

  const make = (category: Category): Scenario => {
    let values: [number, number];
    switch (category) {
      case 'stiff':
        values = twoCardsHard(pick([12, 13, 14, 15, 16]));
        break;
      case 'double':
        values = twoCardsHard(pick([9, 10, 11]));
        break;
      case 'soft':
        values = [1, pick([2, 3, 4, 5, 6, 7])];
        break;
      case 'pair': {
        const v = pick([1, 2, 3, 4, 6, 7, 8, 9, 10]);
        values = [v, v];
        break;
      }
      case 'easy':
        values = rng() < 0.5 ? twoCardsHard(pick([17, 18, 19])) : twoCardsHard(pick([5, 6, 7, 8]));
        break;
    }
    const cards = [card(values[0]), card(values[1])];
    const up = upcard();
    const hand = { cards, bet: 50, fromSplit: false, splitAces: false, doubled: false, surrendered: false, done: false };
    const legal = legalActions(hand, { rules: DEFAULT_RULES, chips: 950, handCount: 1 });
    return { category, cards, up, legal, correct: basicStrategyAction(cards, up, legal) };
  };

  return CATEGORIES.flatMap((c) => Array.from({ length: per }, () => make(c)));
}

function isHowler(s: Scenario, a: Action): boolean {
  const { total, soft } = handValue(s.cards);
  if (a === 'stand' && !soft && total <= 11) return true;
  if ((a === 'hit' || a === 'double') && !soft && total >= 17) return true;
  if (a === 'split' && isPair(s.cards) && (handValue([s.cards[0]!]).total === 10 || s.cards[0]!.rank === '5')) return true;
  if (a === 'surrender' && (soft || total < 15 || total > 16) && !(isPair(s.cards) && s.cards[0]!.rank === '8')) return true;
  return false;
}

function snapshotFor(s: Scenario): TableSnapshot {
  return {
    rules: DEFAULT_RULES,
    handNumber: 7,
    shoe: { remaining: 240, total: 312 },
    dealerName: 'Marco',
    dealerCards: [s.up, null],
    seats: [
      { seatNo: 1, name: 'Sam', isSelf: false, isHuman: false, chips: 1040, bet: 25, insurance: 0, hands: [{ cards: [{ rank: '9', suit: 'D' }, { rank: '7', suit: 'C' }], bet: 25, doubled: false, surrendered: false, fromSplit: false }] },
      { seatNo: 2, name: 'Alex', isSelf: true, isHuman: false, chips: 950, bet: 50, insurance: 0, hands: [{ cards: s.cards, bet: 50, doubled: false, surrendered: false, fromSplit: false }] },
    ],
    chat: [],
    myRecentResults: ['won $50', 'lost $50', 'push'],
  };
}

// ---------------------------------------------------------------------------
// Scoring

interface Score {
  name: string;
  gb?: number;
  n: number;
  agree: number;
  howlers: number;
  firstTry: number;
  blunders: number;
  byCategory: Record<Category, { n: number; agree: number }>;
  msWarm: number[];
  coldMs?: number;
  said: number;
  sayChars: number;
  actions: Record<string, number>;
  samples: { hand: string; up: string; chose: string; correct: string; say: string | null }[];
}

function newScore(name: string, gb?: number): Score {
  return {
    name, gb, n: 0, agree: 0, howlers: 0, firstTry: 0, blunders: 0, msWarm: [], said: 0, sayChars: 0, actions: {}, samples: [],
    byCategory: Object.fromEntries(CATEGORIES.map((c) => [c, { n: 0, agree: 0 }])) as Score['byCategory'],
  };
}

function record(score: Score, s: Scenario, action: Action, extra: { firstTry: boolean; blunder: boolean; say: string | null; ms?: number }) {
  score.n++;
  const ok = action === s.correct;
  if (ok) score.agree++;
  if (isHowler(s, action)) score.howlers++;
  if (extra.firstTry) score.firstTry++;
  if (extra.blunder) score.blunders++;
  if (extra.say) {
    score.said++;
    score.sayChars += extra.say.length;
  }
  if (extra.ms !== undefined) score.msWarm.push(extra.ms);
  score.actions[action] = (score.actions[action] ?? 0) + 1;
  score.byCategory[s.category].n++;
  if (ok) score.byCategory[s.category].agree++;
  if (!ok && score.samples.length < 6) {
    score.samples.push({ hand: s.cards.map(cardToString).join(' '), up: cardToString(s.up), chose: action, correct: s.correct, say: extra.say });
  }
}

async function evalModel(provider: ReturnType<typeof createProvider>, model: string, scenarios: Scenario[], gb?: number): Promise<Score> {
  const agent = new Agent(
    {
      name: 'Alex',
      model,
      persona: 'A regular at the casino who plays to win.',
      chattiness: 0.3,
      role: 'player',
      temperature: Number(values.temperature),
    },
    provider,
    { timeoutMs: Number(values.timeout) },
  );
  const score = newScore(model, gb);
  const run = (s: Scenario) => agent.play(snapshotFor(s), 0, 1, s.legal, s.cards, s.up);

  // The first call loads the model: time it separately.
  const first = await run(scenarios[0]!);
  score.coldMs = first.ms;
  record(score, scenarios[0]!, first.value, { firstTry: first.attempts === 1 && !first.blunder, blunder: first.blunder, say: first.say });

  const queue = scenarios.slice(1).map((s, i) => ({ s, i }));
  const workers = Array.from({ length: Number(values.concurrency) }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const d = await run(job.s);
      record(score, job.s, d.value, { firstTry: d.attempts === 1 && !d.blunder, blunder: d.blunder, say: d.say, ms: d.blunder ? undefined : d.ms });
      process.stdout.write('.');
    }
  });
  await Promise.all(workers);
  process.stdout.write('\n');
  return score;
}

function evalBot(name: string, scenarios: Scenario[]): Score {
  const bot = BOT_FACTORIES[name]!(createRng(1));
  const score = newScore(`(bot) ${name}`);
  for (const s of scenarios) record(score, s, bot.play({ cards: s.cards, dealerUp: s.up, legal: s.legal }), { firstTry: true, blunder: false, say: null });
  return score;
}

// ---------------------------------------------------------------------------

const backend = values.backend as Backend;
if (!BACKENDS.includes(backend) || backend === 'mock') {
  console.error(`Pick a real backend: ${BACKENDS.filter((b) => b !== 'mock').join(', ')}`);
  process.exit(1);
}
const provider = createProvider(backend);
let available: string[];
try {
  available = await provider.listModels();
} catch (err) {
  console.error(`Can't reach the ${provider.name} server: ${(err as Error).message}\n${backendHint(backend)}`);
  process.exit(1);
}

const registry = backend === 'llamacpp' ? loadModelRegistry() : null;
const sizes = new Map(registry?.models.map((m) => [m.id, m.gb]) ?? []);
const models = positionals.length
  ? positionals
  : registry
    ? registry.models.filter(isDownloaded).map((m) => m.id)
    : available;
const unknown = models.filter((m) => !available.includes(m));
if (unknown.length) {
  console.error(`Not available on the ${provider.name} server: ${unknown.join(', ')}`);
  process.exit(1);
}

const scenarios = makeScenarios(Number(values.per), Number(values.seed));
console.log(`Evaluating ${models.length} model(s) on ${scenarios.length} play decisions (${values.per} per category, seed ${values.seed}, temperature ${values.temperature}).`);

const scores: Score[] = [];
for (const m of models) {
  process.stdout.write(`${m.padEnd(18)} `);
  scores.push(await evalModel(provider, m, scenarios, sizes.get(m)));
}
const bots = ['basic', 'random', 'never-bust', 'mimic-dealer'].map((b) => evalBot(b, scenarios));

// ---------------------------------------------------------------------------
// Report

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '-');
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : NaN);

const rows = [...scores].sort((a, b) => b.agree / b.n - a.agree / a.n || a.howlers - b.howlers);
console.table(
  [...rows, ...bots].map((s) => ({
    model: s.name,
    GB: s.gb?.toFixed(2) ?? '',
    agree: pct(s.agree, s.n),
    howlers: s.howlers,
    ...Object.fromEntries(CATEGORIES.map((c) => [c, pct(s.byCategory[c].agree, s.byCategory[c].n)])),
    valid: pct(s.firstTry, s.n),
    blunders: s.blunders,
    'warm ms': Number.isNaN(median(s.msWarm)) ? '' : median(s.msWarm),
    'cold s': s.coldMs !== undefined ? (s.coldMs / 1000).toFixed(1) : '',
    talks: s.name.startsWith('(bot)') ? '' : pct(s.said, s.n),
  })),
);
console.log('agree = matches basic strategy. stiff = hard 12–16, double = hard 9–11, soft = A+2..7, easy = hard 5–8 or 17–19.');
console.log('Action mix per model:');
for (const s of rows) console.log(`  ${s.name.padEnd(18)} ${Object.entries(s.actions).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a} ${n}`).join(', ')}`);

mkdirSync(DATA_DIR, { recursive: true });
const out = join(DATA_DIR, `eval-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`);
writeFileSync(out, JSON.stringify({ seed: values.seed, per: values.per, temperature: values.temperature, backend, scores: [...rows, ...bots] }, null, 2));
console.log(`\nFull results (including sample mistakes): ${out}`);
