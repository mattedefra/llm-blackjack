// Payouts. All amounts are what gets returned to the player's chips
// (the bet itself was already taken when it was placed).

import type { Card } from './cards';
import { handValue, isBlackjack } from './hand';
import type { HandState, Rules } from './rules';

export type HandResult = 'blackjack' | 'win' | 'push' | 'lose' | 'bust' | 'surrender';

export interface HandSettlement {
  result: HandResult;
  /** Chips returned to the player (stake included). */
  payout: number;
  /** payout - bet */
  net: number;
}

/** Dealer play: draw until 17+, standing on soft 17 unless the rules say H17. */
export function dealerShouldHit(cards: readonly Card[], rules: Rules): boolean {
  const { total, soft } = handValue(cards);
  if (total < 17) return true;
  if (total === 17 && soft && rules.dealerHitsSoft17) return true;
  return false;
}

export function settleHand(hand: HandState, dealerCards: readonly Card[], rules: Rules): HandSettlement {
  const bet = hand.bet;
  const done = (result: HandResult, payout: number): HandSettlement => ({ result, payout, net: payout - bet });

  if (hand.surrendered) return done('surrender', bet / 2);

  const player = handValue(hand.cards);
  if (player.total > 21) return done('bust', 0);

  const playerBJ = isBlackjack(hand.cards, hand.fromSplit);
  const dealerBJ = isBlackjack(dealerCards);

  if (playerBJ && dealerBJ) return done('push', bet);
  if (playerBJ) return done('blackjack', bet + bet * rules.blackjackPayout);
  if (dealerBJ) return done('lose', 0);

  const dealer = handValue(dealerCards);
  if (dealer.total > 21) return done('win', bet * 2);
  if (player.total > dealer.total) return done('win', bet * 2);
  if (player.total < dealer.total) return done('lose', 0);
  return done('push', bet);
}

/** Insurance pays 2:1 when the dealer has blackjack. Returns chips returned to the player. */
export function settleInsurance(cost: number, dealerCards: readonly Card[]): number {
  return cost > 0 && isBlackjack(dealerCards) ? cost * 3 : 0;
}
