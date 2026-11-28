import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES } from '../server/engine/rules';
import { MockProvider } from '../server/agents/mockProvider';
import type { SeatsConfig } from '../server/config';
import type { GameEvent, GameState } from '../server/protocol';
import { GameSession } from '../server/session';

const seats: SeatsConfig = {
  dealer: { name: 'Marco', model: 'mock:basic', persona: 'Dealer.', chattiness: 0.3 },
  seats: [
    { seat: 1, name: 'Vince', model: 'mock:basic', persona: 'P.', chattiness: 0.5 },
    { seat: 2, human: true },
    { seat: 3, name: 'Tiff', model: 'mock:random', persona: 'P.', chattiness: 0.5 },
  ],
};

function newSession() {
  return new GameSession(
    { rules: DEFAULT_RULES, seats, provider: new MockProvider({ seed: 3 }), seed: 9, actionDelayMs: 0 },
    { name: 'mock', ok: true },
  );
}

describe('game session (browser protocol)', () => {
  it('plays hands as the human through messages, then cashes out', async () => {
    const session = newSession();
    const states: GameState[] = [];
    const events: GameEvent[] = [];
    let hands = 0;

    session.subscribe((msg) => {
      if (msg.type === 'event') {
        events.push(msg.event);
        return;
      }
      const s = msg.state;
      states.push(s);
      // Never leak the hole card while it's face down: the second dealer card is null until revealed.
      if (s.status === 'playing' && s.dealer.cards.length === 2 && s.dealer.total === null) expect(s.dealer.cards[1]).toBeNull();
      const p = s.prompt;
      if (!p) return;
      // Answer asynchronously, like a browser would.
      queueMicrotask(() => {
        if (p.type === 'bet') {
          if (hands++ >= 5) session.handle({ type: 'cashout' });
          else expect(session.handle({ type: 'deal', bet: 25 })).toBeNull();
        } else if (p.type === 'insurance') session.handle({ type: 'insurance', take: false });
        else if (p.type === 'play') session.handle({ type: 'action', action: p.legal.includes('hit') && hands % 2 ? 'hit' : 'stand' });
      });
    });

    await session.run();
    const last = states.at(-1)!;
    expect(last.status).toBe('ended');
    expect(last.endedReason).toBe('cashout');
    expect(last.handNumber).toBe(5);
    expect(events.filter((e) => e.type === 'roundEnd')).toHaveLength(5);
    const you = last.seats.find((s) => s.isHuman)!;
    expect(you.name).toBe('Newcomer');
    expect(last.seats.find((s) => s.name === 'Vince')!.character).toBe('vince'); // portrait found
  });

  it('rejects bad bets and out-of-turn moves', async () => {
    const session = newSession();
    let first = true;
    session.subscribe((msg) => {
      if (msg.type !== 'state' || msg.state.prompt?.type !== 'bet' || !first) return;
      first = false;
      queueMicrotask(() => {
        expect(session.handle({ type: 'deal', bet: 7 })).toMatch(/at least/);
        expect(session.handle({ type: 'action', action: 'hit' })).toBe('Not your turn');
        session.handle({ type: 'cashout' });
      });
    });
    await session.run();
    expect(session.status).toBe('ended');
  });
});
