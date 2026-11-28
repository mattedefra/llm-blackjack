// Mock bots: make decisions without an LLM, for tests, simulations and offline dev.
// Milestone 2 wraps these in a mock LLMProvider; for now they're plain strategy objects.

import { type Card, type Rng, cardValue } from '../engine/cards';
import { handValue, isPair } from '../engine/hand';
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

/** Round to a legal bet: a multiple of the increment, within the limits. */
export function legalBet(amount: number, { minBet, maxBet, increment }: BetContext): number {
  const rounded = Math.round(amount / increment) * increment;
  return Math.min(Math.max(rounded, minBet), maxBet);
}

/**
 * Plays on vibes: bets bigger after every win and throws in a random big bet, doubles
 * any 9–11 and most soft hands, splits every pair, hits to 15, takes insurance for fun.
 */
export function vibesBot(rng: Rng): Bot {
  let lastChips: number | null = null;
  let streak = 0;
  return {
    name: 'vibes',
    bet: (ctx) => {
      if (lastChips !== null) streak = ctx.chips > lastChips ? streak + 1 : ctx.chips < lastChips ? 0 : streak;
      lastChips = ctx.chips;
      const mult = streak > 0 ? 2 ** Math.min(streak, 3) : rng() < 0.25 ? 5 : 1;
      return legalBet(ctx.minBet * 2 * mult, ctx);
    },
    insurance: () => rng() < 0.6,
    play: ({ cards, legal }) => {
      const { total, soft } = handValue(cards);
      if (legal.includes('split') && isPair(cards)) return 'split';
      if (legal.includes('double') && ((total >= 9 && total <= 11) || (soft && total <= 18 && rng() < 0.7))) return 'double';
      if (total <= 15 || (total === 16 && rng() < 0.5)) return legal.includes('hit') ? 'hit' : 'stand';
      return 'stand';
    },
  };
}

/**
 * Superstitious: bets lucky amounts ($7s), never takes the dealer's bust card (stands
 * on any hard 12+ against 2–6), never hits a hard 16 (or 15 against anything but an
 * ace), only splits aces and 8s, never surrenders, otherwise basic strategy.
 */
export function superstitiousBot(rng: Rng): Bot {
  return {
    name: 'superstitious',
    bet: (ctx) => {
      const lucky = [ctx.minBet * 3.5, ctx.minBet * 7, ctx.minBet * 7, ctx.minBet * 2];
      return legalBet(lucky[Math.floor(rng() * lucky.length)]!, ctx);
    },
    insurance: () => false,
    play: ({ cards, dealerUp, legal }) => {
      const { total, soft } = handValue(cards);
      const up = cardValue(dealerUp);
      const bustCard = up >= 2 && up <= 6;
      if (isPair(cards) && legal.includes('split')) {
        const v = cardValue(cards[0]!);
        if (v === 1 || v === 8) return 'split';
      }
      if (!soft && total >= 12 && bustCard) return 'stand';
      if (!soft && (total === 16 || (total === 15 && up !== 1))) return 'stand';
      const legalNoSplit = legal.filter((a) => a !== 'split' && a !== 'surrender');
      return basicStrategyAction(cards, dealerUp, legalNoSplit);
    },
  };
}

/** Hi-Lo tag: +1 for 2–6, −1 for tens and aces. */
const hiLo = (c: Card) => {
  const v = cardValue(c);
  return v >= 2 && v <= 6 ? 1 : v === 1 || v === 10 ? -1 : 0;
};

/**
 * A card counter who isn't very good at it: keeps a Hi-Lo count of the cards it sees
 * (its own and the dealer's upcard), miscounts now and then, never knows about the
 * shuffle (the count just drifts back to 0), and bets in big jumps on the count. Plays
 * basic strategy, but stands on 16 against a 10 and takes insurance when the count is hot.
 */
export function counterBot(rng: Rng): Bot {
  let count = 0;
  let prev: Card[] = [];
  const see = (c: Card) => {
    count += hiLo(c);
    if (rng() < 0.1) count += rng() < 0.5 ? 1 : -1; // "the count"
  };
  return {
    name: 'counter',
    bet: (ctx) => {
      count = Math.max(-10, Math.min(10, count - Math.sign(count) * 0.5));
      prev = [];
      const units = count >= 2 ? 2 * Math.floor(count) : 1;
      return legalBet(ctx.minBet * units, ctx);
    },
    insurance: () => count >= 3,
    play: ({ cards, dealerUp, legal }) => {
      const same = prev.length > 0 && prev.length <= cards.length && prev.every((c, i) => c.rank === cards[i]!.rank && c.suit === cards[i]!.suit);
      if (same) cards.slice(prev.length).forEach(see);
      else {
        cards.forEach(see);
        if (prev.length === 0) see(dealerUp);
      }
      prev = [...cards];
      const { total, soft } = handValue(cards);
      if (count >= 3 && !soft && total === 16 && cardValue(dealerUp) === 10) return 'stand';
      return basicStrategyAction(cards, dealerUp, legal);
    },
  };
}

export const BOT_FACTORIES: Record<string, (rng: Rng) => Bot> = {
  basic: () => basicStrategyBot(),
  random: (rng) => randomBot(rng),
  'never-bust': () => neverBustBot(),
  'mimic-dealer': () => mimicDealerBot(),
  vibes: (rng) => vibesBot(rng),
  superstitious: (rng) => superstitiousBot(rng),
  counter: (rng) => counterBot(rng),
};
