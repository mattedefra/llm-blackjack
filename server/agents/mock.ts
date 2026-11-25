// Mock bots: make decisions without an LLM, for tests, simulations and offline dev.
// Milestone 2 wraps these in a mock LLMProvider; for now they're plain strategy objects.

import { type Card, type Rng } from '../engine/cards';
import { handValue } from '../engine/hand';
import type { Action } from '../engine/rules';
import { basicStrategyAction, basicStrategyInsurance } from '../stats/basicStrategy';

export interface BetContext {
  chips: number;
  minBet: number;
  maxBet: number;
  increment: number;
}

export interface PlayContext {
  cards: readonly Card[];
  dealerUp: Card;
  legal: readonly Action[];
}

export interface Bot {
  name: string;
  bet(ctx: BetContext): number;
  insurance(ctx: { cost: number; chips: number }): boolean;
  play(ctx: PlayContext): Action;
}

/** Flat-bets the table minimum (or a fixed amount) and plays perfect basic strategy. */
export function basicStrategyBot(opts: { flatBet?: number } = {}): Bot {
  return {
    name: 'basic',
    bet: ({ minBet, maxBet }) => Math.min(Math.max(opts.flatBet ?? minBet, minBet), maxBet),
    insurance: () => basicStrategyInsurance(),
    play: ({ cards, dealerUp, legal }) => basicStrategyAction(cards, dealerUp, legal),
  };
}

/** Random legal moves and random bets. A good fuzzer for the engine. */
export function randomBot(rng: Rng): Bot {
  return {
    name: 'random',
    bet: ({ minBet, maxBet, increment }) => {
      const steps = Math.floor((maxBet - minBet) / increment);
      return minBet + Math.floor(rng() * (steps + 1)) * increment;
    },
    insurance: () => rng() < 0.3,
    play: ({ legal }) => legal[Math.floor(rng() * legal.length)]!,
  };
}

/** Never busts: stands on any hard 12+ or soft 18+, otherwise hits. A classic losing strategy. */
export function neverBustBot(): Bot {
  return {
    name: 'never-bust',
    bet: ({ minBet }) => minBet,
    insurance: () => false,
    play: ({ cards, legal }) => {
      const { total, soft } = handValue(cards);
      if (soft ? total >= 18 : total >= 12) return 'stand';
      return legal.includes('hit') ? 'hit' : 'stand';
    },
  };
}

/** Plays like the dealer: hits below 17, stands on 17+. */
export function mimicDealerBot(): Bot {
  return {
    name: 'mimic-dealer',
    bet: ({ minBet }) => minBet,
    insurance: () => false,
    play: ({ cards, legal }) => (handValue(cards).total < 17 && legal.includes('hit') ? 'hit' : 'stand'),
  };
}

export const BOT_FACTORIES: Record<string, (rng: Rng) => Bot> = {
  basic: () => basicStrategyBot(),
  random: (rng) => randomBot(rng),
  'never-bust': () => neverBustBot(),
  'mimic-dealer': () => mimicDealerBot(),
};
