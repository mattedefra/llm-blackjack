// Basic strategy for multi-deck, dealer stands on soft 17, double after split,
// late surrender, no resplit of aces. Used by the mock bots and to MEASURE how
// often a model deviates. It is never shown to the models.

import { type Card, cardValue } from '../engine/cards';
import { handValue, isPair } from '../engine/hand';
import type { Action } from '../engine/rules';

/** Chart codes: H hit, S stand, D double (else hit), Ds double (else stand), P split, R surrender (else hit). */
type Code = 'H' | 'S' | 'D' | 'Ds' | 'P' | 'R';

// Columns: dealer upcard 2,3,4,5,6,7,8,9,10,A
const COLS = 10;

function row(codes: string): Code[] {
  const r = codes.trim().split(/\s+/) as Code[];
  if (r.length !== COLS) throw new Error(`Bad strategy row: ${codes}`);
  return r;
}

const HARD: Record<number, Code[]> = {
  8: row('H H H H H H H H H H'),
  9: row('H D D D D H H H H H'),
  10: row('D D D D D D D D H H'),
  11: row('D D D D D D D D D H'),
  12: row('H H S S S H H H H H'),
  13: row('S S S S S H H H H H'),
  14: row('S S S S S H H H H H'),
  15: row('S S S S S H H H R H'),
  16: row('S S S S S H H R R R'),
  17: row('S S S S S S S S S S'),
};

// Keyed by the soft total (A,2 = 13 … A,9 = 20).
const SOFT: Record<number, Code[]> = {
  13: row('H H H D D H H H H H'),
  14: row('H H H D D H H H H H'),
  15: row('H H D D D H H H H H'),
  16: row('H H D D D H H H H H'),
  17: row('H D D D D H H H H H'),
  18: row('S Ds Ds Ds Ds S S H H H'),
  19: row('S S S S S S S S S S'),
  20: row('S S S S S S S S S S'),
};

// Keyed by the value of one card of the pair (A = 1). "H"/"S"/"D" mean: don't split, play this.
const PAIRS: Record<number, Code[]> = {
  1: row('P P P P P P P P P P'),
  2: row('P P P P P P H H H H'),
  3: row('P P P P P P H H H H'),
  4: row('H H H P P H H H H H'),
  5: row('D D D D D D D D H H'),
  6: row('P P P P P H H H H H'),
  7: row('P P P P P P H H H H'),
  8: row('P P P P P P P P P P'),
  9: row('P P P P P S P P S S'),
  10: row('S S S S S S S S S S'),
};

function column(dealerUp: Card): number {
  const v = cardValue(dealerUp);
  return v === 1 ? 9 : v - 2;
}

function lookupTotals(cards: readonly Card[], col: number): Code {
  const { total, soft } = handValue(cards);
  if (soft) {
    if (total <= 12) return 'H'; // A,A that can't be split
    if (total >= 21) return 'S';
    return SOFT[total]![col]!;
  }
  if (total <= 8) return 'H';
  if (total >= 17) return 'S';
  return HARD[total]![col]!;
}

/** The basic-strategy play for this hand, chosen from the legal actions. */
export function basicStrategyAction(cards: readonly Card[], dealerUp: Card, legal: readonly Action[]): Action {
  const col = column(dealerUp);
  const can = (a: Action) => legal.includes(a);

  let code: Code | null = null;
  if (isPair(cards) && can('split')) {
    const pairCode = PAIRS[cardValue(cards[0]!)]![col]!;
    if (pairCode === 'P') return 'split';
    code = pairCode;
  }
  code ??= lookupTotals(cards, col);

  switch (code) {
    case 'R':
      if (can('surrender')) return 'surrender';
      return can('hit') ? 'hit' : 'stand';
    case 'D':
      if (can('double')) return 'double';
      return can('hit') ? 'hit' : 'stand';
    case 'Ds':
      if (can('double')) return 'double';
      return 'stand';
    case 'H':
      return can('hit') ? 'hit' : 'stand';
    case 'P':
    case 'S':
      return 'stand';
  }
}

/** Basic strategy never takes insurance. */
export function basicStrategyInsurance(): boolean {
  return false;
}
