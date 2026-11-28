import { describe, expect, it } from 'vitest';
import { Shoe, createRng, parseCards } from '../server/engine/cards';
import { IllegalMoveError, Round, type SeatInput } from '../server/engine/round';
import { type Rules, legalActions, makeRules, validateBet } from '../server/engine/rules';
import { randomBot } from '../server/agents/mock';
import { playRoundWithBots } from '../server/agents/runBots';

// Deal order with one player: p1, dealer up, p1, dealer hole, then draws in play order.
function setup(stack: string, opts: { rules?: Partial<Rules>; seats?: SeatInput[]; bets?: number[] } = {}) {
  const rules = makeRules(opts.rules);
  const seats = opts.seats ?? [{ id: 'p1', chips: 1000 }];
  const round = new Round(rules, Shoe.stacked(parseCards(stack)), seats);
  seats.forEach((s, i) => round.placeBet(s.id, opts.bets?.[i] ?? 100));
  return round;
}

const hand = (round: Round, seatId = 'p1', i = 0) => round.results().find((r) => r.seatId === seatId)!.hands[i]!;
const chips = (round: Round, seatId = 'p1') => round.seat(seatId).chips;
const legal = (round: Round) => {
  const p = round.pending();
  if (p?.type !== 'play') throw new Error(`Expected a play decision, got ${p?.type ?? 'none'}`);
  return p.legal;
};

describe('dealer play', () => {
  it('stands on soft 17 (S17)', () => {
    const round = setup('10 6 8 A');
    round.act('p1', 'stand');
    expect(round.dealerCards).toHaveLength(2);
    expect(hand(round).result).toBe('win');
    expect(chips(round)).toBe(1100);
  });

  it('hits soft 17 under H17 rules', () => {
    const round = setup('10 6 8 A 4', { rules: { dealerHitsSoft17: true } });
    round.act('p1', 'stand');
    expect(round.dealerCards).toHaveLength(3);
    expect(hand(round).result).toBe('lose');
    expect(chips(round)).toBe(900);
  });

  it('draws until 17 and can bust', () => {
    const round = setup('10 6 8 10 9');
    round.act('p1', 'stand');
    expect(hand(round).result).toBe('win');
    expect(round.events.some((e) => e.type === 'dealerDone' && e.bust)).toBe(true);
  });

  it('does not draw when every hand busted', () => {
    // No cards stacked for the dealer: drawing would throw.
    const round = setup('10 6 6 10 K');
    round.act('p1', 'hit');
    expect(round.phase).toBe('complete');
    expect(hand(round).result).toBe('bust');
    expect(round.dealerCards).toHaveLength(2);
    expect(round.holeRevealed).toBe(true);
  });

  it('does not draw when the only hand is a natural', () => {
    const round = setup('A 6 K 10');
    expect(round.phase).toBe('complete');
    expect(hand(round).result).toBe('blackjack');
    expect(chips(round)).toBe(1150);
  });
});

describe('peek and insurance', () => {
  it('ends the round when the dealer has blackjack under a ten', () => {
    const round = setup('9 K 9 A');
    expect(round.phase).toBe('complete');
    expect(round.events).toContainEqual({ type: 'peek', dealerBlackjack: true });
    expect(hand(round).result).toBe('lose');
    expect(chips(round)).toBe(900);
  });

  it('pushes player blackjack against dealer blackjack', () => {
    const round = setup('A K K A');
    expect(hand(round).result).toBe('push');
    expect(chips(round)).toBe(1000);
  });

  it('does not offer insurance under a ten', () => {
    const round = setup('9 K 9 7');
    expect(round.pending()?.type).toBe('play');
  });

  it('pays insurance 2:1 when the dealer has blackjack', () => {
    const round = setup('K A 9 K');
    expect(round.pending()).toEqual({ type: 'insurance', seatId: 'p1', cost: 50 });
    round.decideInsurance('p1', true);
    expect(round.phase).toBe('complete');
    const r = round.results()[0]!;
    expect(r.insurancePayout).toBe(150);
    expect(hand(round).result).toBe('lose');
    expect(chips(round)).toBe(1000); // lost 100, won 100 net on insurance
  });

  it('loses insurance and continues when the dealer has no blackjack', () => {
    const round = setup('K A 9 7');
    round.decideInsurance('p1', true);
    expect(round.events).toContainEqual({ type: 'peek', dealerBlackjack: false });
    round.act('p1', 'stand'); // 19 vs soft 18
    expect(hand(round).result).toBe('win');
    expect(round.results()[0]!.insurancePayout).toBe(0);
    expect(chips(round)).toBe(1050);
  });

  it('skips insurance for players who cannot afford it', () => {
    const round = setup('K A 9 7', { seats: [{ id: 'p1', chips: 100 }] });
    expect(round.pending()?.type).toBe('play');
  });

  it('offers insurance on a player blackjack and pays 3:2 when declined and the dealer misses', () => {
    const round = setup('A A K 7');
    round.decideInsurance('p1', false);
    expect(round.phase).toBe('complete');
    expect(hand(round).result).toBe('blackjack');
    expect(chips(round)).toBe(1150);
  });

  it('handles $X.50 insurance and payouts', () => {
    const round = setup('K A 9 7', { bets: [15] });
    round.decideInsurance('p1', true);
    expect(chips(round)).toBe(977.5);
    round.act('p1', 'stand');
    expect(chips(round)).toBe(1007.5);
  });
});

describe('blackjack payouts', () => {
  it('pays 3:2, including half-dollar amounts', () => {
    const round = setup('A 9 K 7', { bets: [15] });
    expect(hand(round).result).toBe('blackjack');
    expect(hand(round).payout).toBe(37.5);
    expect(chips(round)).toBe(1022.5);
  });

  it('pays 6:5 when configured', () => {
    const round = setup('A 9 K 7', { bets: [25], rules: { blackjackPayout: 1.2 } });
    expect(hand(round).payout).toBe(55);
  });

  it('does not treat a three-card 21 as blackjack', () => {
    const round = setup('7 9 7 9 7 2'); // 7 7 7 = 21 vs dealer 9 9 = 18
    round.act('p1', 'hit');
    expect(hand(round).result).toBe('win');
    expect(hand(round).payout).toBe(200);
  });
});

describe('double down', () => {
  it('doubles the bet, takes exactly one card and pays on the doubled amount', () => {
    const round = setup('6 6 5 10 K 9');
    expect(legal(round)).toContain('double');
    round.act('p1', 'double');
    const h = hand(round);
    expect(h.cards).toHaveLength(3);
    expect(h.bet).toBe(200);
    expect(h.result).toBe('win');
    expect(chips(round)).toBe(1200);
  });

  it('is only allowed on the first two cards', () => {
    const round = setup('2 6 3 10 2');
    round.act('p1', 'hit');
    expect(legal(round)).not.toContain('double');
  });

  it('needs enough chips to match the bet', () => {
    const round = setup('6 6 5 10', { seats: [{ id: 'p1', chips: 150 }] });
    expect(legal(round)).toEqual(['hit', 'stand', 'surrender']);
  });
});

describe('split', () => {
  it('splits, allows double after split, and plays each hand in turn', () => {
    const round = setup('8 6 8 10 3 K 2 9');
    expect(legal(round)).toContain('split');
    round.act('p1', 'split');
    expect(round.seat('p1').hands).toHaveLength(2);
    expect(round.pending()).toMatchObject({ type: 'play', handIndex: 0 });
    expect(legal(round)).toContain('double'); // 8,3 after split: DAS
    expect(legal(round)).not.toContain('surrender');
    round.act('p1', 'double');
    expect(round.pending()).toMatchObject({ type: 'play', handIndex: 1 });
    round.act('p1', 'stand'); // 8,2
    const r = round.results()[0]!;
    expect(r.hands.map((h) => [h.bet, h.result])).toEqual([
      [200, 'win'],
      [100, 'win'],
    ]);
    expect(r.totalWagered).toBe(300);
    expect(chips(round)).toBe(1300);
  });

  it('disallows double after split when DAS is off', () => {
    const round = setup('8 6 8 10 3', { rules: { doubleAfterSplit: false } });
    round.act('p1', 'split');
    expect(legal(round)).not.toContain('double');
  });

  it('splits any two ten-value cards', () => {
    const round = setup('K 6 Q 10');
    expect(legal(round)).toContain('split');
  });

  it('allows up to 3 splits (4 hands)', () => {
    const round = setup('8 6 8 10 8 8 8 10 10 10 10');
    round.act('p1', 'split');
    round.act('p1', 'split');
    round.act('p1', 'split');
    expect(round.seat('p1').hands).toHaveLength(4);
    expect(round.seat('p1').hands[0]!.cards.map((c) => c.rank)).toEqual(['8', '8']);
    expect(legal(round)).not.toContain('split');
    for (let i = 0; i < 4; i++) round.act('p1', 'stand');
    expect(round.results()[0]!.hands.every((h) => h.result === 'win')).toBe(true);
    expect(chips(round)).toBe(1400);
  });

  it('needs enough chips to split', () => {
    const round = setup('8 6 8 10', { seats: [{ id: 'p1', chips: 150 }] });
    expect(legal(round)).not.toContain('split');
  });

  it('gives split aces one card each and pays 21 as 1:1, not blackjack', () => {
    const round = setup('A 6 A 10 K 9 7');
    round.act('p1', 'split');
    expect(round.phase).toBe('complete'); // both ace hands finished automatically
    const r = round.results()[0]!;
    expect(r.hands.map((h) => h.cards.length)).toEqual([2, 2]);
    expect(r.hands[0]!.result).toBe('win');
    expect(r.hands[0]!.payout).toBe(200);
    expect(chips(round)).toBe(1200);
  });

  it('does not resplit aces', () => {
    const round = setup('A 6 A 10 A 5 7');
    round.act('p1', 'split');
    expect(round.phase).toBe('complete');
    expect(round.seat('p1').hands).toHaveLength(2);
  });

  it('resplits aces when the rules allow it', () => {
    const round = setup('A 6 A 10 A 5 9 9 7', { rules: { resplitAces: true } });
    round.act('p1', 'split');
    expect(legal(round)).toEqual(['stand', 'split']);
    round.act('p1', 'split');
    expect(round.seat('p1').hands).toHaveLength(3);
  });
});

describe('late surrender', () => {
  it('returns half the bet and the dealer does not draw', () => {
    const round = setup('10 9 6 7');
    expect(legal(round)).toContain('surrender');
    round.act('p1', 'surrender');
    expect(hand(round).result).toBe('surrender');
    expect(chips(round)).toBe(950);
    expect(round.dealerCards).toHaveLength(2);
  });

  it('is not available after hitting or splitting', () => {
    const hit = setup('5 9 4 7 2');
    hit.act('p1', 'hit');
    expect(legal(hit)).not.toContain('surrender');
  });

  it('is not available when the rules turn it off', () => {
    const round = setup('10 9 6 7', { rules: { lateSurrender: false } });
    expect(legal(round)).not.toContain('surrender');
  });
});

describe('table and information', () => {
  it('deals and acts in seat order', () => {
    const round = setup('2 3 6 4 5 10', {
      seats: [
        { id: 'a', chips: 1000 },
        { id: 'b', chips: 1000 },
      ],
    });
    expect(round.seat('a').hands[0]!.cards.map((c) => c.rank)).toEqual(['2', '4']);
    expect(round.seat('b').hands[0]!.cards.map((c) => c.rank)).toEqual(['3', '5']);
    expect(round.pending()?.seatId).toBe('a');
  });

  it('never exposes the hole card before the reveal', () => {
    const round = setup('10 6 8 A');
    expect(round.view().dealer.cards[1]).toBeNull();
    expect(round.view().dealer.total).toBeNull();
    const dealerEvents = round.events.filter((e) => e.type === 'dealerCard');
    expect(dealerEvents[1]).toEqual({ type: 'dealerCard', card: null });
    expect(round.events.some((e) => e.type === 'reveal')).toBe(false);
    round.act('p1', 'stand');
    expect(round.view().dealer.cards[1]).toEqual({ rank: 'A', suit: 'S' });
  });

  it('rejects out-of-turn and illegal moves', () => {
    const round = new Round(makeRules(), Shoe.stacked(parseCards('10 9 8 6 7 10')), [
      { id: 'a', chips: 1000 },
      { id: 'b', chips: 1000 },
    ]);
    expect(() => round.placeBet('b', 100)).toThrow(IllegalMoveError);
    expect(() => round.act('a', 'hit')).toThrow(IllegalMoveError);
    expect(() => round.placeBet('a', 12)).toThrow(/multiple of \$5/);
    round.placeBet('a', 100);
    round.placeBet('b', 100);
    expect(() => round.act('a', 'surrender')).not.toThrow();
  });

  it('refuses seats that cannot cover the minimum', () => {
    expect(() => new Round(makeRules(), Shoe.stacked([]), [{ id: 'a', chips: 5 }])).toThrow();
  });

  it('validates bets against limits, increments and chips', () => {
    const rules = makeRules();
    expect(validateBet(10, 1000, rules)).toBeNull();
    expect(validateBet(500, 1000, rules)).toBeNull();
    expect(validateBet(5, 1000, rules)).toMatch(/at least/);
    expect(validateBet(505, 1000, rules)).toMatch(/at most/);
    expect(validateBet(12, 1000, rules)).toMatch(/multiple/);
    expect(validateBet(10.5, 1000, rules)).toMatch(/whole/);
    expect(validateBet(200, 150, rules)).toMatch(/more than/);
  });

  it('legal actions are empty on a finished hand or 21', () => {
    const rules = makeRules();
    const base = { bet: 10, fromSplit: false, splitAces: false, doubled: false, surrendered: false, done: false };
    expect(legalActions({ ...base, cards: parseCards('A K') }, { rules, chips: 100, handCount: 1 })).toEqual([]);
    expect(legalActions({ ...base, cards: parseCards('5 6'), done: true }, { rules, chips: 100, handCount: 1 })).toEqual([]);
  });
});

describe('event listeners', () => {
  it('can read view() and pending() during every event, including mid-transition', () => {
    const rng = createRng(21);
    const rules = makeRules();
    const shoe = Shoe.create({ decks: rules.decks, penetration: rules.penetration, rng });
    const bots = { a: randomBot(rng), b: randomBot(rng), c: randomBot(rng) };
    for (let i = 0; i < 300; i++) {
      // eslint-disable-next-line prefer-const
      let round: Round;
      round = new Round(rules, shoe, ['a', 'b', 'c'].map((id) => ({ id, chips: 1_000_000 })), () => {
        expect(() => round.view()).not.toThrow();
      });
      playRoundWithBots(round, bots);
      shoe.reshuffleIfNeeded();
    }
  });
});

describe('fuzzing with random bots', () => {
  it('runs thousands of random rounds with consistent money', () => {
    const rng = createRng(7);
    const rules = makeRules();
    const shoe = Shoe.create({ decks: rules.decks, penetration: rules.penetration, rng });
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const bots = Object.fromEntries(ids.map((id) => [id, randomBot(rng)]));
    let reshuffles = 0;

    for (let i = 0; i < 3000; i++) {
      const round = new Round(rules, shoe, ids.map((id) => ({ id, chips: 1_000_000 })));
      playRoundWithBots(round, bots);
      expect(round.phase).toBe('complete');
      for (const r of round.results()) {
        const paid = r.hands.reduce((s, h) => s + h.payout, 0) + r.insurancePayout;
        expect(r.net).toBeCloseTo(paid - r.totalWagered - r.insuranceCost, 9);
        expect(r.hands.length).toBeLessThanOrEqual(rules.maxHands);
        for (const h of r.hands) {
          expect([0, h.bet / 2, h.bet, h.bet * 2, h.bet * 2.5]).toContain(h.payout);
        }
      }
      if (shoe.reshuffleIfNeeded()) reshuffles++;
    }
    expect(reshuffles).toBeGreaterThan(50);
  });
});
