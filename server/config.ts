// Loading and validating config/seats.json.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_DIR = join(PROJECT_ROOT, 'config');
export const DATA_DIR = join(PROJECT_ROOT, 'data');

export interface ModelSeatConfig {
  seat: number;
  human?: false;
  name: string;
  /** Portrait id under web/public/art/characters (defaults to the lowercase name). */
  character?: string;
  model: string;
  persona: string;
  chattiness: number;
  think?: boolean;
  temperature?: number;
}

export interface HumanSeatConfig {
  seat: number;
  human: true;
  name?: string;
}

export type SeatConfig = ModelSeatConfig | HumanSeatConfig;

export interface DealerConfig {
  name: string;
  character?: string;
  model: string;
  persona: string;
  chattiness: number;
  think?: boolean;
  temperature?: number;
}

export interface SeatsConfig {
  defaults?: { think?: boolean; temperature?: number };
  /** Live table talk; see ChatSettings in table.ts. false = models only answer when the human names them. */
  chat?: Partial<import('./table').ChatSettings> | false;
  dealer: DealerConfig;
  seats: SeatConfig[];
}

export function loadSeatsConfig(path = join(CONFIG_DIR, 'seats.json')): SeatsConfig {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as SeatsConfig;
  return validateSeatsConfig(raw);
}

export function validateSeatsConfig(cfg: SeatsConfig): SeatsConfig {
  const problems: string[] = [];
  if (!cfg.dealer?.name || !cfg.dealer?.model) problems.push('dealer needs a name and a model');
  if (!Array.isArray(cfg.seats) || cfg.seats.length === 0) problems.push('at least one seat is required');
  const numbers = new Set<number>();
  let humans = 0;
  for (const s of cfg.seats ?? []) {
    if (!Number.isInteger(s.seat) || s.seat < 1) problems.push(`invalid seat number ${String(s.seat)}`);
    if (numbers.has(s.seat)) problems.push(`seat ${s.seat} is listed twice`);
    numbers.add(s.seat);
    if (s.human) {
      humans++;
      continue;
    }
    if (!s.name || !s.model) problems.push(`seat ${s.seat} needs a name and a model`);
    if (typeof s.chattiness !== 'number' || s.chattiness < 0 || s.chattiness > 1) {
      problems.push(`seat ${s.seat} chattiness must be between 0 and 1`);
    }
  }
  if (humans > 1) problems.push('only one human seat is supported');
  if (problems.length) throw new Error(`Invalid seats config:\n  - ${problems.join('\n  - ')}`);

  // Apply defaults and sort by seat number (seat 1 = first base, acts first).
  const d = cfg.defaults ?? {};
  const withDefaults = <T extends { think?: boolean; temperature?: number }>(x: T): T => ({
    ...x,
    think: x.think ?? d.think,
    temperature: x.temperature ?? d.temperature,
  });
  return {
    ...cfg,
    dealer: withDefaults(cfg.dealer),
    seats: [...cfg.seats].sort((a, b) => a.seat - b.seat).map((s) => (s.human ? s : withDefaults(s))),
  };
}

/** Every model the config refers to. */
export function configuredModels(cfg: SeatsConfig): string[] {
  const models = new Set<string>([cfg.dealer.model]);
  for (const s of cfg.seats) if (!s.human) models.add(s.model);
  return [...models];
}
