import { describe, expect, it } from 'vitest';
import { Shoe, createRng, freshDecks, parseCards } from '../server/engine/cards';
import { handValue, isBlackjack, isBust, isPair } from '../server/engine/hand';

describe('cards and shoe', () => {
  it('builds a 6-deck shoe of 312 cards with 96 ten-value cards', () => {
    const cards = freshDecks(6);
    expect(cards).toHaveLength(312);
    expect(cards.filter((c) => ['10', 'J', 'Q', 'K'].includes(c.rank))).toHaveLength(96);
    expect(cards.filter((c) => c.rank === 'A')).toHaveLength(24);
  });

  it('is deterministic for the same seed and different across seeds', () => {
    const deal = (seed: number) => {
      const shoe = Shoe.create({ decks: 6, penetration: 0.75, rng: createRng(seed) });
      return Array.from({ length: 20 }, () => shoe.draw());
    };
    expect(deal(42)).toEqual(deal(42));
    expect(deal(42)).not.toEqual(deal(43));
  });

  it('flags the cut card around 75% and reshuffles only when asked', () => {
    const shoe = Shoe.create({ decks: 6, penetration: 0.75, rng: createRng(1) });
    let dealt = 0;
    while (!shoe.cutCardReached) {
      shoe.draw();
      dealt++;
    }
    expect(dealt).toBeGreaterThan(312 * 0.72);
    expect(dealt).toBeLessThan(312 * 0.78);
    // Keeps dealing from the same shoe until the round ends.
    shoe.draw();
    expect(shoe.remaining).toBe(312 - dealt - 1);
    expect(shoe.reshuffleIfNeeded()).toBe(true);
    expect(shoe.remaining).toBe(312);
    expect(shoe.cutCardReached).toBe(false);
    expect(shoe.reshuffleIfNeeded()).toBe(false);
  });

  it('stacked shoe deals in order and throws when exhausted', () => {
    const shoe = Shoe.stacked(parseCards('AS KH'));
    expect(shoe.draw()).toEqual({ rank: 'A', suit: 'S' });
    expect(shoe.draw()).toEqual({ rank: 'K', suit: 'H' });
    expect(() => shoe.draw()).toThrow();
  });
});

describe('hand values', () => {
  const v = (s: string) => handValue(parseCards(s));

  it('counts one ace as 11 when it fits', () => {
    expect(v('A 6')).toEqual({ total: 17, soft: true });
    expect(v('A K')).toEqual({ total: 21, soft: true });
  });

  it('handles multiple aces', () => {
    expect(v('A A')).toEqual({ total: 12, soft: true });
    expect(v('A A A')).toEqual({ total: 13, soft: true });
    expect(v('A A 9')).toEqual({ total: 21, soft: true });
    expect(v('A A K')).toEqual({ total: 12, soft: false });
    expect(v('A A A A A A A A A A A')).toEqual({ total: 21, soft: true });
  });

  it('turns soft into hard', () => {
    expect(v('A 6 9')).toEqual({ total: 16, soft: false });
    expect(v('A 5 5')).toEqual({ total: 21, soft: true });
    expect(v('A 5 5 K')).toEqual({ total: 21, soft: false });
  });

  it('distinguishes blackjack from a 21 with three or more cards', () => {
    expect(isBlackjack(parseCards('A K'))).toBe(true);
    expect(isBlackjack(parseCards('10 A'))).toBe(true);
    expect(isBlackjack(parseCards('7 7 7'))).toBe(false);
    expect(isBlackjack(parseCards('A 5 5'))).toBe(false);
    expect(isBlackjack(parseCards('A K'), true)).toBe(false); // from a split
  });

  it('detects busts', () => {
    expect(isBust(parseCards('K Q 2'))).toBe(true);
    expect(isBust(parseCards('K Q A'))).toBe(false);
  });

  it('treats any two ten-value cards as a pair', () => {
    expect(isPair(parseCards('K Q'))).toBe(true);
    expect(isPair(parseCards('10 J'))).toBe(true);
    expect(isPair(parseCards('8 8'))).toBe(true);
    expect(isPair(parseCards('A K'))).toBe(false);
    expect(isPair(parseCards('8 8 8'))).toBe(false);
  });
});
