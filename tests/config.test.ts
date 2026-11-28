import { describe, expect, it } from 'vitest';
import { applyModelOverride, validateSeatsConfig, type SeatsConfig } from '../server/config';

const cfg = (): SeatsConfig =>
  validateSeatsConfig({
    dealer: { name: 'D', model: 'm0', persona: 'p', chattiness: 0.5 },
    seats: [
      { seat: 1, name: 'A', model: 'm1', persona: 'p', chattiness: 0.5 },
      { seat: 2, human: true },
      { seat: 3, name: 'B', model: 'm2', persona: 'p', chattiness: 0.5 },
      { seat: 4, name: 'C', model: 'm3', persona: 'p', chattiness: 0.5 },
    ],
  });

const models = (c: SeatsConfig) => [c.dealer.model, ...c.seats.map((s) => (s.human ? 'human' : s.model))];

describe('LLM_MODEL override', () => {
  it('leaves the config alone when unset or blank', () => {
    expect(models(applyModelOverride(cfg(), undefined))).toEqual(['m0', 'm1', 'human', 'm2', 'm3']);
    expect(models(applyModelOverride(cfg(), ' , '))).toEqual(['m0', 'm1', 'human', 'm2', 'm3']);
  });
  it('seats one model everywhere', () => {
    expect(models(applyModelOverride(cfg(), 'llama3.2'))).toEqual(['llama3.2', 'llama3.2', 'human', 'llama3.2', 'llama3.2']);
  });
  it('gives the dealer the first and deals a list round-robin to the seats', () => {
    expect(models(applyModelOverride(cfg(), 'a, b'))).toEqual(['a', 'a', 'human', 'b', 'a']);
  });
});
