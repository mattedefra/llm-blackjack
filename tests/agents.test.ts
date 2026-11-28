import { describe, expect, it } from 'vitest';
import { parseCard, parseCards } from '../server/engine/cards';
import { DEFAULT_RULES, makeRules } from '../server/engine/rules';
import { Agent, type AgentConfig, type DebugEntry } from '../server/agents/agent';
import { MockProvider } from '../server/agents/mockProvider';
import { cleanSay, describeTable, playSchema, type TableSnapshot } from '../server/agents/prompts';
import type { DecideRequest, DecideResponse, LLMProvider } from '../server/agents/provider';
import { parseJsonLoose } from '../server/agents/provider';
import { Table, type TableEvent } from '../server/table';
import type { SeatsConfig } from '../server/config';

const hand = parseCards('10H 6C');
const up = parseCard('KS');
const snap: TableSnapshot = {
  rules: DEFAULT_RULES,
  handNumber: 3,
  shoe: { remaining: 260, total: 312 },
  dealerName: 'Marco',
  dealerCards: [up, null],
  seats: [
    { seatNo: 1, name: 'Vince', isSelf: true, isHuman: false, chips: 950, bet: 50, insurance: 0, hands: [{ cards: hand, bet: 50, doubled: false, surrendered: false, fromSplit: false }] },
    { seatNo: 2, name: 'Dolores', isSelf: false, isHuman: false, chips: 1000, bet: 25, insurance: 0, hands: [{ cards: parseCards('9D 9C'), bet: 25, doubled: false, surrendered: false, fromSplit: false }] },
  ],
  chat: [{ speaker: 'Dolores', text: 'Nobody touch my lucky card.', kind: 'player' }],
  myRecentResults: ['won $50', 'lost $25'],
};

const cfg = (model: string): AgentConfig => ({ name: 'Vince', model, persona: 'A card counter.', chattiness: 1, role: 'player' });

/** A provider that replays scripted raw answers and records requests. */
class ScriptedProvider implements LLMProvider {
  readonly name = 'scripted';
  readonly requests: DecideRequest[] = [];
  constructor(private readonly answers: (string | { error: string })[]) {}
  async listModels() {
    return ['scripted'];
  }
  async decide<T>(req: DecideRequest): Promise<DecideResponse<T>> {
    this.requests.push(req);
    const a = this.answers.shift() ?? '{}';
    if (typeof a !== 'string') return { raw: '', parsed: null, ms: 5, error: a.error };
    return { raw: a, parsed: parseJsonLoose<T>(a), ms: 5 };
  }
}

describe('prompts', () => {
  it('describes the table without the hole card', () => {
    const text = describeTable(snap);
    expect(text).toContain('Dealer (Marco) shows: K♠ [face down]');
    expect(text).toContain('Seat 1 Vince (YOU): $950 in chips, bet $50, hand: 10♥ 6♣ (hard 16)');
    expect(text).toContain('Dolores: Nobody touch my lucky card.');
    expect(text).toContain('Your recent results: won $50, lost $25.');
    expect(text).toMatch(/about 5 of 6 decks left/);
  });

  it('builds the action enum from the legal moves only', () => {
    const schema = playSchema(['hit', 'stand']) as { properties: { action: { enum: string[] } } };
    expect(schema.properties.action.enum).toEqual(['hit', 'stand']);
  });

  it('cleans up say lines', () => {
    expect(cleanSay('  hello   there ')).toBe('hello there');
    expect(cleanSay('')).toBeNull();
    expect(cleanSay('null')).toBeNull();
    expect(cleanSay(42)).toBeNull();
    const long = cleanSay('x'.repeat(300))!;
    expect(long.length).toBe(200);
    expect(long.endsWith('…')).toBe(true);
  });

  it('parses JSON wrapped in think blocks or code fences', () => {
    expect(parseJsonLoose('<think>hmm</think>{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonLoose('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(parseJsonLoose('Sure! {"a":3} hope that helps')).toEqual({ a: 3 });
    expect(parseJsonLoose('no json here')).toBeNull();
  });
});

describe('agent validation, retries and fallbacks', () => {
  const legal = ['hit', 'stand', 'surrender'] as const;

  it('accepts a valid answer on the first try', async () => {
    const p = new ScriptedProvider(['{"action":"hit","say":"Card me."}']);
    const d = await new Agent(cfg('scripted'), p).play(snap, 0, 1, [...legal], hand, up);
    expect(d).toMatchObject({ value: 'hit', say: 'Card me.', blunder: false, attempts: 1 });
    expect(p.requests[0]!.user).toContain('Legal actions: hit, stand, surrender.');
    expect(p.requests[0]!.system).toContain('You are Vince');
  });

  it('retries once with the error appended, then accepts', async () => {
    const p = new ScriptedProvider(['{"action":"split","say":null}', '{"action":"stand","say":null}']);
    const d = await new Agent(cfg('scripted'), p).play(snap, 0, 1, [...legal], hand, up);
    expect(d).toMatchObject({ value: 'stand', blunder: false, attempts: 2 });
    expect(p.requests[1]!.user).toContain('"split" is not legal here; legal: hit, stand, surrender');
  });

  it('falls back to stand and counts a blunder after two bad answers', async () => {
    const p = new ScriptedProvider(['not json', '{"action":"fold"}']);
    const log: DebugEntry[] = [];
    const d = await new Agent(cfg('scripted'), p, { debug: (e) => log.push(e) }).play(snap, 0, 1, [...legal], hand, up);
    expect(d).toMatchObject({ value: 'stand', say: null, blunder: true, attempts: 2 });
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ kind: 'play', attempt: 1, raw: 'not json', rejected: 'answer was not valid JSON' });
  });

  it('does not retry a timeout', async () => {
    const p = new ScriptedProvider([{ error: 'timed out after 30000 ms' }]);
    const d = await new Agent(cfg('scripted'), p).play(snap, 0, 1, [...legal], hand, up);
    expect(d).toMatchObject({ value: 'stand', blunder: true, attempts: 1, problem: 'timed out after 30000 ms' });
    expect(p.requests).toHaveLength(1);
  });

  it('validates bets: limits, $5 steps, chips', async () => {
    const agent = (answers: string[]) => new Agent(cfg('scripted'), new ScriptedProvider(answers));
    expect((await agent(['{"bet":50,"say":null}']).bet(snap, 950, 500)).value).toBe(50);
    expect((await agent(['{"bet":"75","say":null}']).bet(snap, 950, 500)).value).toBe(75);
    const bad = await agent(['{"bet":12}', '{"bet":5000}']).bet(snap, 950, 500);
    expect(bad).toMatchObject({ value: DEFAULT_RULES.minBet, blunder: true });
    expect(bad.problem).toMatch(/at most/);
  });

  it('a silent or unparseable reaction is not a blunder', async () => {
    const silent = await new Agent(cfg('scripted'), new ScriptedProvider(['{"say":null}'])).react(snap, 'x', 0);
    expect(silent).toMatchObject({ say: null, blunder: false });
    const garbage = await new Agent(cfg('scripted'), new ScriptedProvider(['??', '??'])).react(snap, 'x', 0);
    expect(garbage).toMatchObject({ say: null, blunder: false });
  });

  it('works end to end with the mock provider, including flaky, broken and slow models', async () => {
    const mock = new MockProvider();
    const flaky = await new Agent(cfg('mock:flaky'), mock).play(snap, 0, 1, [...legal], hand, up);
    expect(flaky).toMatchObject({ value: 'surrender', blunder: false, attempts: 2 }); // basic strategy: surrender 16 v 10
    const broken = await new Agent(cfg('mock:broken'), mock).play(snap, 0, 1, [...legal], hand, up);
    expect(broken).toMatchObject({ value: 'stand', blunder: true });
    const slow = await new Agent(cfg('mock:slow'), mock, { timeoutMs: 20 }).play(snap, 0, 1, [...legal], hand, up);
    expect(slow).toMatchObject({ value: 'stand', blunder: true, attempts: 1 });
  });
});

describe('table with mock agents', () => {
  const seats = (models: string[]): SeatsConfig => ({
    dealer: { name: 'Marco', model: 'mock:basic', persona: 'Dealer.', chattiness: 0.5 },
    seats: [
      ...models.map((model, i) => ({ seat: i + 1, name: `P${i + 1}`, model, persona: 'Player.', chattiness: 0.5 })),
      { seat: models.length + 1, human: true as const },
    ],
  });

  it('plays many rounds; chips only change by what the rounds paid', async () => {
    const events: TableEvent[] = [];
    const table = new Table({
      rules: DEFAULT_RULES,
      seats: seats(['mock:basic', 'mock:random', 'mock:flaky', 'mock:never-bust']),
      provider: new MockProvider({ seed: 5 }),
      seed: 11,
      onEvent: (e) => events.push(e),
    });
    expect(table.players.map((p) => p.name)).toEqual(['P1', 'P2', 'P3', 'P4']); // no human controller → no human seat

    for (let i = 0; i < 200; i++) {
      const before = new Map(table.players.map((p) => [p.id, p.chips]));
      const res = await table.playRound();
      if (!res) break;
      for (const s of res) expect(table.player(s.seatId).chips).toBeCloseTo(before.get(s.seatId)! + s.net, 9);
    }
    // The hole card never travels in the event stream before its reveal.
    for (const e of events) if (e.type === 'engine' && e.event.type === 'dealerCard') expect(e.event.card === null || typeof e.event.card === 'object').toBe(true);
    const holeDeals = events.filter((e) => e.type === 'engine' && e.event.type === 'dealerCard' && e.event.card === null);
    expect(holeDeals.length).toBe(table.handNumber);
    // The flaky model recovers on retry, so it never blunders.
    const flakyBlunders = events.filter((e) => e.type === 'decision' && e.seatId === 'seat3' && e.blunder);
    expect(flakyBlunders).toHaveLength(0);
    expect(events.some((e) => e.type === 'chat')).toBe(true);
  });

  it('seats leave when they cannot cover the minimum', async () => {
    const left: string[] = [];
    const table = new Table({
      rules: makeRules({ buyIn: 30 }),
      seats: seats(['mock:random', 'mock:random']),
      provider: new MockProvider({ seed: 2 }),
      seed: 3,
      onEvent: (e) => {
        if (e.type === 'seatLeft') left.push(e.name);
      },
    });
    let rounds = 0;
    while ((await table.playRound()) && rounds < 500) rounds++;
    expect(left.sort()).toEqual(['P1', 'P2']);
    expect(table.seatedPlayers).toHaveLength(0);
    expect(await table.playRound()).toBeNull();
  });

  it('blunders are reported and the round still completes', async () => {
    const events: TableEvent[] = [];
    const table = new Table({
      rules: DEFAULT_RULES,
      seats: seats(['mock:broken']),
      provider: new MockProvider(),
      seed: 1,
      onEvent: (e) => events.push(e),
    });
    const res = await table.playRound();
    expect(res).not.toBeNull();
    const bet = events.find((e) => e.type === 'decision' && e.kind === 'bet');
    expect(bet).toMatchObject({ value: 10, blunder: true });
  });
});
