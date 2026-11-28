// A fake LLMProvider that plays with the mock bots and canned chat lines.
// The model name picks the behaviour:
//   mock:basic, mock:random, mock:never-bust, mock:mimic-dealer — strategy bots
//   mock:vibes, mock:superstitious, mock:counter — persona bots (see a seat's style.mock)
//   mock:flaky   — answers illegally on the first try, correctly on the retry
//   mock:broken  — always answers garbage (exercises the fallback)
//   mock:slow    — never answers in time (exercises the timeout)

import { type Rng, createRng } from '../engine/cards';
import { BOT_FACTORIES, type Bot } from './mock';
import type { DecideRequest, DecideResponse, LLMProvider } from './provider';

const LINES = {
  bet: ['Feeling good about this one.', 'Same as last time.', "Let's go.", 'Come on, shoe.'],
  play: ['Card me.', 'Easy.', 'Here we go…', "Don't do this to me.", 'Trust the process.'],
  win: ['Told you.', 'Pay the man!', 'Never in doubt.', 'Nice.'],
  lose: ['Unreal.', 'Of course.', 'This shoe hates me.', 'Next one.'],
  push: ['Fine, keep it.', 'A tie. Riveting.'],
  addressed: ['What?', "Don't look at me.", 'Hey, I play my own hand.'],
  banter: ['Anyone else hungry?', 'This carpet is giving me a headache.', 'My horoscope said hit everything.', 'Who brought the cold deck?'],
  wild: ['The shoe is sentient and it hates me.', 'I married a slot machine once. Long story.', 'Marco is three raccoons in a vest.'],
  dealer: ['Next hand.', 'Cards are cards.', 'Bets, please.', 'House thanks you.'],
};

export class MockProvider implements LLMProvider {
  readonly name = 'mock';
  private readonly rng: Rng;
  private readonly bots = new Map<string, Bot>();
  private readonly flakyCalls = new Map<string, number>();

  constructor(opts: { seed?: number; talkProbability?: number; latencyMs?: number } = {}) {
    this.rng = createRng(opts.seed ?? 1);
    this.talk = opts.talkProbability ?? 0.25;
    this.latencyMs = opts.latencyMs ?? 0;
  }
  private readonly talk: number;
  private readonly latencyMs: number;

  async listModels(): Promise<string[]> {
    return [...Object.keys(BOT_FACTORIES).map((k) => `mock:${k}`), 'mock:flaky', 'mock:broken', 'mock:slow'];
  }

  async decide<T>(req: DecideRequest): Promise<DecideResponse<T>> {
    const started = performance.now();
    const kind = req.model.replace(/^mock:/, '');

    if (kind === 'slow') {
      await new Promise((r) => setTimeout(r, req.timeoutMs));
      return { raw: '', parsed: null, ms: req.timeoutMs, error: `timed out after ${req.timeoutMs} ms` };
    }
    if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));
    if (kind === 'broken') return this.reply('I think I will hit, maybe?', started);

    const ctx = req.context;
    if (!ctx) throw new Error('MockProvider needs a decision context');
    const bot = this.botFor(kind === 'flaky' ? 'basic' : kind, req.system);
    let answer: Record<string, unknown>;

    switch (ctx.kind) {
      case 'bet':
        answer = { bet: bot.bet(ctx), say: this.maybe(LINES.bet) };
        break;
      case 'insurance':
        answer = { insurance: bot.insurance(ctx), say: null };
        break;
      case 'play':
        answer = { action: bot.play(ctx), say: this.maybe(LINES.play) };
        break;
      case 'reaction': {
        if (ctx.chat) {
          const pool = ctx.wild ? LINES.wild : ctx.dealer ? LINES.dealer : ctx.addressed ? LINES.addressed : LINES.banter;
          answer = { say: this.pick(pool) };
          break;
        }
        const pool = ctx.dealer ? LINES.dealer : ctx.addressed ? LINES.addressed : ctx.net > 0 ? LINES.win : ctx.net < 0 ? LINES.lose : LINES.push;
        answer = { say: ctx.addressed ? this.pick(pool) : this.maybe(pool, 0.6) };
        break;
      }
    }

    if (kind === 'flaky') {
      // Every other call in a row from the same prompt is wrong first.
      const n = (this.flakyCalls.get(req.system) ?? 0) + 1;
      this.flakyCalls.set(req.system, n);
      if (n % 2 === 1) {
        if (ctx.kind === 'play') answer = { action: 'fold', say: null };
        if (ctx.kind === 'bet') answer = { bet: 7, say: null };
      }
    }
    return this.reply(JSON.stringify(answer), started);
  }

  private reply<T>(raw: string, started: number): DecideResponse<T> {
    let parsed: T | null = null;
    try {
      parsed = JSON.parse(raw) as T;
    } catch {
      parsed = null;
    }
    return { raw, parsed, ms: Math.round(performance.now() - started) };
  }

  /** One bot per model and seat (the system prompt names the seat): persona bots keep state. */
  private botFor(kind: string, seat: string): Bot {
    const key = `${kind}\n${seat}`;
    let bot = this.bots.get(key);
    if (!bot) {
      const factory = BOT_FACTORIES[kind];
      if (!factory) throw new Error(`Unknown mock model "mock:${kind}"`);
      bot = factory(this.rng);
      this.bots.set(key, bot);
    }
    return bot;
  }

  private pick(pool: string[]): string {
    return pool[Math.floor(this.rng() * pool.length)]!;
  }

  private maybe(pool: string[], p = this.talk): string | null {
    return this.rng() < p ? this.pick(pool) : null;
  }
}
