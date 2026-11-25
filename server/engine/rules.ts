// House rules and legal-move computation.

import type { Card } from './cards';
import { handValue, isPair } from './hand';
import defaultRulesJson from '../../config/rules.json';

export interface Rules {
  decks: number;
  /** Fraction of the shoe dealt before the cut card. */
  penetration: number;
  /** false = S17 (stand on soft 17), true = H17. */
  dealerHitsSoft17: boolean;
  /** Blackjack pays this multiple of the bet: 1.5 = 3:2, 1.2 = 6:5. */
  blackjackPayout: number;
  /** Dealer checks for blackjack under an Ace or 10-value upcard. */
  dealerPeek: boolean;
  insurance: boolean;
  doubleAfterSplit: boolean;
  /** Maximum hands a player can have after splitting (4 = up to 3 splits). */
  maxHands: number;
  resplitAces: boolean;
  hitSplitAces: boolean;
  lateSurrender: boolean;
  minBet: number;
  maxBet: number;
  betIncrement: number;
  buyIn: number;
}

export const DEFAULT_RULES: Rules = Object.freeze({ ...(defaultRulesJson as Rules) });

export function makeRules(overrides: Partial<Rules> = {}): Rules {
  return { ...DEFAULT_RULES, ...overrides };
}

export type Action = 'hit' | 'stand' | 'double' | 'split' | 'surrender';
export const ACTIONS: readonly Action[] = ['hit', 'stand', 'double', 'split', 'surrender'];

/** The state of one player hand, as far as rules care. */
export interface HandState {
  cards: Card[];
  /** The total amount wagered on this hand (doubled hands include the double). */
  bet: number;
  fromSplit: boolean;
  /** This hand came from splitting aces. */
  splitAces: boolean;
  doubled: boolean;
  surrendered: boolean;
  /** No more actions on this hand. */
  done: boolean;
}

export interface LegalContext {
  rules: Rules;
  /** Chips the player has left (not counting what is already on the table). */
  chips: number;
  /** How many hands the player currently has (1 unless they've split). */
  handCount: number;
}

export function legalActions(hand: HandState, ctx: LegalContext): Action[] {
  const { rules, chips, handCount } = ctx;
  if (hand.done) return [];
  const { total } = handValue(hand.cards);
  if (total >= 21) return [];

  const firstTwo = hand.cards.length === 2;
  const canAfford = chips >= hand.bet;
  const legal: Action[] = [];

  if (!hand.splitAces || rules.hitSplitAces) legal.push('hit');
  legal.push('stand');

  if (firstTwo && canAfford && (!hand.fromSplit || rules.doubleAfterSplit) && (!hand.splitAces || rules.hitSplitAces)) {
    legal.push('double');
  }

  if (firstTwo && canAfford && isPair(hand.cards) && handCount < rules.maxHands) {
    const isAces = hand.cards[0]!.rank === 'A';
    if (!(isAces && hand.splitAces && !rules.resplitAces)) legal.push('split');
  }

  if (rules.lateSurrender && firstTwo && !hand.fromSplit && handCount === 1) {
    legal.push('surrender');
  }

  return legal;
}

/** Is `amount` a valid bet for a player holding `chips`? Returns an error message or null. */
export function validateBet(amount: number, chips: number, rules: Rules): string | null {
  if (!Number.isFinite(amount) || !Number.isInteger(amount)) return 'Bet must be a whole number';
  if (amount < rules.minBet) return `Bet must be at least $${rules.minBet}`;
  if (amount > rules.maxBet) return `Bet must be at most $${rules.maxBet}`;
  if (amount % rules.betIncrement !== 0) return `Bet must be a multiple of $${rules.betIncrement}`;
  if (amount > chips) return `Bet $${amount} is more than your $${chips} in chips`;
  return null;
}

/** The largest valid bet for a player holding `chips` (0 if they can't cover the minimum). */
export function maxBetFor(chips: number, rules: Rules): number {
  const cap = Math.min(rules.maxBet, Math.floor(chips / rules.betIncrement) * rules.betIncrement);
  return cap >= rules.minBet ? cap : 0;
}
