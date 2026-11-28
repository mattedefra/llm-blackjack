import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { createRng, parseCard, parseCards } from '../server/engine/cards';
import { type Action, DEFAULT_RULES } from '../server/engine/rules';
import { Agent } from '../server/agents/agent';
import { counterBot, legalBet, superstitiousBot, vibesBot, type BetContext } from '../server/agents/mock';
import { betPrompt, playPrompt, playerSystemPrompt, type PlayStyle, type TableSnapshot } from '../server/agents/prompts';
import type { DecideRequest, DecideResponse, LLMProvider } from '../server/agents/provider';
import { loadSeatsConfig, useMockModels, validateSeatsConfig, type SeatsConfig } from '../server/config';

const style: PlayStyle = { bet: ['Always bet $70.'], play: ['Never hit a hard 12+ when the dealer shows 2-6.'] };

const snap: TableSnapshot = {
  rules: DEFAULT_RULES,
  handNumber: 1,
  shoe: { remaining: 300, total: 312 },
  dealerName: 'Marco',
  dealerCards: [parseCard('5S'), null],
  seats: [{ seatNo: 1, name: 'Dolores', isSelf: true, isHuman: false, chips: 1000, bet: 70, insurance: 0, hands: [{ cards: parseCards('10H 2C'), bet: 70, doubled: false, surrendered: false, fromSplit: false }] }],
  chat: [],
  myRecentResults: [],
};

describe('play style in prompts', () => {
  it('puts a "How you play" block in the system prompt', () => {
    const sys = playerSystemPrompt('Dolores', 'A superstitious retiree.', 0.5, style);
    expect(sys).toContain('How you play');
    expect(sys).toContain('- Betting: Always bet $70.');
    expect(sys).toContain('- Playing: Never hit a hard 12+');
  });
  it('leaves the system prompt alone without a style', () => {
    expect(playerSystemPrompt('Dolores', 'p', 0.5)).not.toContain('How you play');
  });
  it('repeats only the relevant rules on each decision', () => {
    const bet = betPrompt(snap, 1000, 500, style);
    expect(bet).toContain('How you bet: Always bet $70.');
    expect(bet).not.toContain('Never hit');
    const play = playPrompt(snap, 0, 1, ['hit', 'stand'], style);
    expect(play).toContain('How you play: Never hit a hard 12+');
    expect(play).not.toContain('Always bet');
  });
  it('the agent sends its style to the model', async () => {
    const seen: DecideRequest[] = [];
    const provider: LLMProvider = {
      name: 'rec',
      listModels: async () => ['m'],
      decide: async <T,>(req: DecideRequest): Promise<DecideResponse<T>> => {
        seen.push(req);
        return { raw: '{"bet":70,"say":null}', parsed: { bet: 70, say: null } as T, ms: 1 };
      },
    };
    const agent = new Agent({ name: 'Dolores', model: 'm', persona: 'p', chattiness: 0, role: 'player', style }, provider);
    const d = await agent.bet(snap, 1000, 500);
    expect(d.value).toBe(70);
    expect(seen[0]!.system).toContain('- Betting: Always bet $70.');
    expect(seen[0]!.user).toContain('How you bet: Always bet $70.');
  });
});

describe('play style config', () => {
  const base = (s: unknown): SeatsConfig =>
    ({
      dealer: { name: 'D', model: 'm0', persona: 'p', chattiness: 0.5 },
      seats: [{ seat: 1, name: 'A', model: 'm1', persona: 'p', chattiness: 0.5, style: s }],
    }) as SeatsConfig;

  it('accepts a valid style', () => {
    expect(() => validateSeatsConfig(base({ bet: ['a'], play: ['b'], mock: 'vibes' }))).not.toThrow();
  });
  it('rejects bad styles', () => {
    expect(() => validateSeatsConfig(base('bold'))).toThrow(/style must be an object/);
    expect(() => validateSeatsConfig(base({ bet: 'big' }))).toThrow(/style.bet must be a list/);
    expect(() => validateSeatsConfig(base({ play: [''] }))).toThrow(/style.play must be a list/);
    expect(() => validateSeatsConfig(base({ mock: 'nope' }))).toThrow(/style.mock must be one of/);
    expect(() => validateSeatsConfig(base({ vibes: true }))).toThrow(/unknown key "vibes"/);
  });
  it('the shipped seats all have a style, and mock mode uses each seat\'s bot', () => {
    const cfg = loadSeatsConfig(fileURLToPath(new URL('../config/seats.json', import.meta.url)));
    const players = cfg.seats.filter((s) => !s.human);
    expect(players.every((s) => !s.human && s.style?.play?.length && s.style.bet?.length)).toBe(true);
    const mock = useMockModels(cfg);
    expect(mock.dealer.model).toBe('mock:basic');
    expect(mock.seats.flatMap((s) => (s.human ? [] : [s.model]))).toEqual(['mock:counter', 'mock:superstitious', 'mock:basic', 'mock:vibes']);
  });
  it('falls back to round-robin mock bots for seats without one', () => {
    const cfg = validateSeatsConfig(base(undefined));
    expect(useMockModels(cfg).seats[0]).toMatchObject({ model: 'mock:basic' });
  });
});

describe('persona mock bots', () => {
  const ctx = (chips = 1000): BetContext => ({ chips, minBet: 10, maxBet: 500, increment: 5 });
  const play = (bot: ReturnType<typeof vibesBot>, cards: string, up: string, legal: Action[] = ['hit', 'stand', 'double', 'split', 'surrender']) =>
    bot.play({ cards: parseCards(cards), dealerUp: parseCard(up), legal });

  it('legalBet rounds and clamps', () => {
    expect(legalBet(72, ctx())).toBe(70);
    expect(legalBet(3, ctx())).toBe(10);
    expect(legalBet(9999, ctx())).toBe(500);
  });

  it('superstitious never takes the bust card and never splits 10s', () => {
    const bot = superstitiousBot(createRng(1));
    expect(play(bot, '10H 2C', '2S')).toBe('stand'); // basic strategy would hit
    expect(play(bot, '10H 6C', '10S')).toBe('stand'); // never hits 16, never surrenders
    expect(play(bot, '10H KC', '6S')).toBe('stand');
    expect(play(bot, '8H 8C', '10S')).toBe('split');
    expect(play(bot, '9H 9C', '6S')).not.toBe('split');
    expect(bot.insurance({ cost: 5, chips: 100 })).toBe(false);
    for (let i = 0; i < 20; i++) expect([20, 35, 70]).toContain(bot.bet(ctx()));
  });

  it('vibes splits everything, doubles 9-11 and presses after wins', () => {
    const bot = vibesBot(createRng(2));
    expect(play(bot, '10H KC', '6S')).toBe('split');
    expect(play(bot, '5H 4C', '10S')).toBe('double');
    expect(play(bot, '10H 5C', '6S', ['hit', 'stand'])).toBe('hit');
    expect(play(bot, '10H 8C', 'AS', ['hit', 'stand'])).toBe('stand');
    bot.bet(ctx(1000));
    const afterWin = bot.bet(ctx(1100));
    const afterTwoWins = bot.bet(ctx(1200));
    expect(afterWin).toBeGreaterThanOrEqual(40);
    expect(afterTwoWins).toBeGreaterThan(afterWin);
  });

  it('counter bets up on a hot count and stands 16 vs 10 when it does', () => {
    const bot = counterBot(createRng(3));
    expect(bot.bet(ctx())).toBe(10);
    // Feed it a pile of small cards.
    for (const cards of ['2H 3C 4D', '5H 6C 2D', '3H 4C 5D', '6H 2C 3D']) {
      bot.play({ cards: parseCards(cards), dealerUp: parseCard('5S'), legal: ['stand'] });
    }
    expect(bot.bet(ctx())).toBeGreaterThan(40);
    expect(bot.insurance({ cost: 5, chips: 100 })).toBe(true);
    expect(bot.play({ cards: parseCards('10H 6C'), dealerUp: parseCard('KS'), legal: ['hit', 'stand', 'surrender'] })).toBe('stand');
  });

  it('persona bots differ from basic strategy over a session', async () => {
    const { MockProvider } = await import('../server/agents/mockProvider');
    const { Table } = await import('../server/table');
    const seats = useMockModels(loadSeatsConfig(fileURLToPath(new URL('../config/seats.json', import.meta.url))));
    const table = new Table({ rules: DEFAULT_RULES, seats, provider: new MockProvider({ seed: 5 }), seed: 5, chat: false });
    const bets = new Map<string, Set<number>>();
    table.on((e) => {
      if (e.type === 'decision' && e.kind === 'bet') {
        const set = bets.get(e.seatId) ?? new Set<number>();
        set.add(e.value as number);
        bets.set(e.seatId, set);
      }
    });
    for (let i = 0; i < 30; i++) if (!(await table.playRound())) break;
    const kenji = table.players.find((p) => p.name === 'Kenji')!;
    const tiff = table.players.find((p) => p.name === 'Tiff')!;
    expect(bets.get(kenji.id)!.size).toBe(1); // flat bettor
    expect(bets.get(tiff.id)!.size).toBeGreaterThan(1);
  });
});
