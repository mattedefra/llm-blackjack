import { describe, expect, it } from 'vitest';
import { parseCard, parseCards } from '../server/engine/cards';
import type { Action } from '../server/engine/rules';
import { basicStrategyAction } from '../server/stats/basicStrategy';

const ALL: Action[] = ['hit', 'stand', 'double', 'split', 'surrender'];
const play = (hand: string, up: string, legal: Action[] = ALL) => basicStrategyAction(parseCards(hand), parseCard(up), legal);

describe('basic strategy chart (S17, DAS, late surrender)', () => {
  it('hard totals', () => {
    expect(play('10 6', '6')).toBe('stand');
    expect(play('10 6', '7')).toBe('hit');
    expect(play('10 2', '3')).toBe('hit');
    expect(play('10 2', '4')).toBe('stand');
    expect(play('6 5', 'A')).toBe('hit');
    expect(play('6 5', '10')).toBe('double');
    expect(play('5 4', '2')).toBe('hit');
    expect(play('5 4', '3')).toBe('double');
  });

  it('soft totals', () => {
    expect(play('A 7', '2')).toBe('stand');
    expect(play('A 7', '3')).toBe('double');
    expect(play('A 7', '9')).toBe('hit');
    expect(play('A 6', '2')).toBe('hit');
    expect(play('A 2', '5')).toBe('double');
    expect(play('A 8', '6')).toBe('stand');
    // Can't double with three cards: D → hit, Ds → stand.
    expect(play('A 2 4', '5', ['hit', 'stand'])).toBe('hit');
    expect(play('A 3 4', '4', ['hit', 'stand'])).toBe('stand');
  });

  it('pairs', () => {
    expect(play('A A', 'A')).toBe('split');
    expect(play('8 8', 'A')).toBe('split');
    expect(play('K Q', '6')).toBe('stand');
    expect(play('9 9', '7')).toBe('stand');
    expect(play('9 9', '8')).toBe('split');
    expect(play('5 5', '9')).toBe('double');
    expect(play('4 4', '5')).toBe('split');
    expect(play('4 4', '4')).toBe('hit');
    // Split not allowed: play the total.
    expect(play('8 8', '10', ['hit', 'stand', 'double', 'surrender'])).toBe('surrender');
    expect(play('A A', '6', ['hit', 'stand'])).toBe('hit');
  });

  it('surrender', () => {
    expect(play('10 6', '10')).toBe('surrender');
    expect(play('10 6', '9')).toBe('surrender');
    expect(play('10 5', '10')).toBe('surrender');
    expect(play('10 5', 'A')).toBe('hit');
    expect(play('10 6', '10', ['hit', 'stand'])).toBe('hit');
  });
});
