// Hand values: soft/hard totals, blackjack, bust, pairs.

import { type Card, cardValue } from './cards';

export interface HandValue {
  total: number;
  /** True when an ace is counted as 11. */
  soft: boolean;
}

export function handValue(cards: readonly Card[]): HandValue {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    total += cardValue(c);
    if (c.rank === 'A') aces++;
  }
  // At most one ace can ever count as 11.
  if (aces > 0 && total + 10 <= 21) return { total: total + 10, soft: true };
  return { total, soft: false };
}

/** A natural: exactly two cards totalling 21, not from a split. */
export function isBlackjack(cards: readonly Card[], fromSplit = false): boolean {
  return !fromSplit && cards.length === 2 && handValue(cards).total === 21;
}

export function isBust(cards: readonly Card[]): boolean {
  return handValue(cards).total > 21;
}

/** Two cards of equal blackjack value. Any two 10-value cards count as a pair. */
export function isPair(cards: readonly Card[]): boolean {
  return cards.length === 2 && cardValue(cards[0]!) === cardValue(cards[1]!);
}

export function describeHand(cards: readonly Card[]): string {
  const { total, soft } = handValue(cards);
  if (isBlackjack(cards)) return 'blackjack';
  if (total > 21) return `bust (${total})`;
  return `${soft ? 'soft' : 'hard'} ${total}`;
}
