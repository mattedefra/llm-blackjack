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

function newSession(dealerStepMs = 0, provider = new MockProvider({ seed: 3 })) {
  return new GameSession(
    { rules: DEFAULT_RULES, seats, provider, seed: 9, actionDelayMs: 0, dealerStepMs },
    { name: 'mock', ok: true },
  );
}

/** Answer every prompt like a browser would; cash out after `rounds` hands. */
function autoplay(session: GameSession, rounds: number, onState?: (s: GameState) => void) {
  let hands = 0;
  session.subscribe((msg) => {
    if (msg.type !== 'state') return;
    onState?.(msg.state);
    const p = msg.state.prompt;
    if (!p) return;
    queueMicrotask(() => {
      if (p.type === 'bet') session.handle(hands++ >= rounds ? { type: 'cashout' } : { type: 'deal', bet: 25 });
      else if (p.type === 'insurance') session.handle({ type: 'insurance', take: false });
      else if (p.type === 'play') session.handle({ type: 'action', action: 'stand' });
    });
  });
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

  it("plays the dealer's turn out one step at a time", async () => {
    const session = newSession(5);
    let maxJump = 0;
    let prevCards = 0;
    let sawHiddenResults = false;
    autoplay(session, 6, (s) => {
      const n = s.dealer.cards.length;
      if (s.status === 'playing' && n > prevCards && prevCards >= 2) maxJump = Math.max(maxJump, n - prevCards);
      prevCards = n;
      // Hole card face up but the dealer not done yet: nobody's result is on show.
      if (s.dealer.total !== null && s.seats.some((x) => x.inRound && x.hands.some((h) => h.result === null))) {
        sawHiddenResults = true;
        expect(s.seats.every((x) => x.hands.every((h) => h.result === null))).toBe(true);
      }
    });
    await session.run();
    expect(maxJump).toBe(1); // never two dealer cards at once
    expect(sawHiddenResults).toBe(true);
  });

  it('stop() ends an abandoned game: no more model calls', async () => {
    const provider = new MockProvider({ seed: 3 });
    let calls = 0;
    const decide = provider.decide.bind(provider);
    provider.decide = ((req: Parameters<typeof decide>[0]) => {
      calls++;
      return decide(req);
    }) as typeof provider.decide;
    const session = newSession(0, provider);
    session.subscribe((msg) => {
      if (msg.type !== 'state') return;
      const p = msg.state.prompt;
      if (p?.type === 'bet') queueMicrotask(() => session.handle({ type: 'deal', bet: 25 }));
      // Walk away in the middle of the hand, like clicking New Game.
      if (p?.type === 'play' || p?.type === 'insurance') queueMicrotask(() => session.stop());
    });
    await session.run(); // returns instead of waiting on the human forever
    const after = calls;
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(after);
  });
});
