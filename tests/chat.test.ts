import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RULES } from '../server/engine/rules';
import { MockProvider } from '../server/agents/mockProvider';
import type { DecideRequest } from '../server/agents/provider';
import type { SeatsConfig } from '../server/config';
import { Table, type ChatSettings } from '../server/table';
import type { ChatLine } from '../server/agents/prompts';
import { typingText } from '../web/src/typing';

const seats: SeatsConfig = {
  dealer: { name: 'Marco', model: 'mock:basic', persona: 'Dealer.', chattiness: 0.3 },
  seats: [
    { seat: 1, name: 'Vince', model: 'mock:basic', persona: 'P.', chattiness: 0.6 },
    { seat: 2, human: true },
    { seat: 3, name: 'Tiff', model: 'mock:basic', persona: 'P.', chattiness: 0.7 },
  ],
};

const human = { bet: async () => 10, insurance: async () => false, play: async () => 'stand' as const };

function setup(chat: Partial<ChatSettings> | false) {
  const provider = new MockProvider({ seed: 1 });
  const calls: DecideRequest[] = [];
  const decide = provider.decide.bind(provider);
  provider.decide = (req) => {
    calls.push(req);
    return decide(req);
  };
  const lines: ChatLine[] = [];
  const table = new Table({ rules: DEFAULT_RULES, seats, provider, seed: 4, human, chat, onEvent: (e) => e.type === 'chat' && lines.push(e.line) });
  return { table, calls, lines };
}

async function settle(table: Table) {
  for (let i = 0; i < 200 && table.chatting; i++) await new Promise((r) => setImmediate(r));
}

afterEach(() => vi.useRealTimers());

describe('live table chat', () => {
  it('always answers whoever the human names, even with chat off', async () => {
    const { table, lines } = setup(false);
    table.humanSay('Tiff, Marco, what is going on?');
    await settle(table);
    expect(lines.map((l) => l.speaker)).toEqual(['Newcomer', 'Tiff', 'Marco']);
  });

  it('keeps model-to-model chatter inside the per-minute budget', async () => {
    const { table, calls } = setup({ followUp: 1, perMinute: 3, unhinged: 0 });
    table.humanSay('Tough crowd tonight.');
    await settle(table);
    // One answer to the human, then follow-ups until the budget (3 calls a minute) runs out.
    expect(calls.length).toBeLessThanOrEqual(3);
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it('pipes up after a quiet stretch, sometimes off the rails', async () => {
    vi.useFakeTimers();
    const { table, calls, lines } = setup({ idleSeconds: 10, unhinged: 1, followUp: 0 });
    table.startChatter();
    await vi.advanceTimersByTimeAsync(20_000);
    table.stopChatter();
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[0]!.user).toMatch(/gone quiet/);
    expect(calls[0]!.user).toMatch(/off the rails/);
    expect(calls[0]!.temperature).toBe(1);
    expect(lines.length).toBeGreaterThanOrEqual(1);
  });

  it('shows who is typing while a reply is being written, then clears it', async () => {
    const { table } = setup(false);
    const typing: string[][] = [];
    table.on((e) => e.type === 'typing' && typing.push(e.names));
    table.humanSay('Tiff, Marco, what is going on?');
    await settle(table);
    expect(typing).toEqual([['Tiff'], [], ['Marco'], []]);
    expect(table.typing).toEqual([]);
  });

  it('lists everyone typing at once during round reactions', async () => {
    const chatty: SeatsConfig = {
      dealer: { ...seats.dealer, chattiness: 1 },
      seats: seats.seats.map((s) => (s.human ? s : { ...s, chattiness: 1 })),
    };
    const provider = new MockProvider({ seed: 1, latencyMs: 5 });
    const table = new Table({ rules: DEFAULT_RULES, seats: chatty, provider, seed: 4, human, chat: false });
    let most: string[] = [];
    table.on((e) => {
      if (e.type === 'typing' && e.names.length > most.length) most = e.names;
    });
    await table.playRound();
    expect([...most].sort()).toEqual(['Marco', 'Tiff', 'Vince']);
    expect(table.typing).toEqual([]);
  });
});

describe('typing label', () => {
  it('reads naturally for one, two and more names', () => {
    expect(typingText([])).toBeNull();
    expect(typingText(['Vince'])).toBe('Vince is typing');
    expect(typingText(['Vince', 'Tiff'])).toBe('Vince and Tiff are typing');
    expect(typingText(['Vince', 'Tiff', 'Marco'])).toBe('Vince, Tiff and Marco are typing');
  });
});
