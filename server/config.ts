// Loading and validating config/seats.json.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { BOT_FACTORIES } from './agents/mock';
import type { PlayStyle } from './agents/prompts';

export type { PlayStyle };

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
  /** How this seat bets and plays, as concrete rules. See PlayStyle. */
  style?: PlayStyle;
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

/**
 * Which seats file to read: an explicit path, else SEATS_CONFIG, else config/seats.local.json
 * (gitignored, for your own models), else config/seats.json.
 */
export function seatsConfigPath(path?: string): string {
  if (path) return path;
  if (process.env.SEATS_CONFIG) return process.env.SEATS_CONFIG;
  const local = join(CONFIG_DIR, 'seats.local.json');
  return existsSync(local) ? local : join(CONFIG_DIR, 'seats.json');
}

export function loadSeatsConfig(path?: string): SeatsConfig {
  const raw = JSON.parse(readFileSync(seatsConfigPath(path), 'utf8')) as SeatsConfig;
  return applyModelOverride(validateSeatsConfig(raw), process.env.LLM_MODEL);
}

/**
 * LLM_MODEL="name" seats that one model everywhere; "a,b,c" gives the dealer the first
 * and deals the list round-robin to the model seats. Personas and names are kept.
 */
export function applyModelOverride(cfg: SeatsConfig, override: string | undefined): SeatsConfig {
  const models = (override ?? '').split(',').map((m) => m.trim()).filter(Boolean);
  if (!models.length) return cfg;
  let i = 0;
  return {
    ...cfg,
    dealer: { ...cfg.dealer, model: models[0]! },
    seats: cfg.seats.map((s) => (s.human ? s : { ...s, model: models[i++ % models.length]! })),
  };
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
    if (s.style !== undefined) problems.push(...styleProblems(s.style, `seat ${s.seat}`));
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

function styleProblems(style: unknown, where: string): string[] {
  if (typeof style !== 'object' || style === null || Array.isArray(style)) return [`${where} style must be an object`];
  const out: string[] = [];
  const st = style as Record<string, unknown>;
  for (const key of Object.keys(st)) {
    if (!['bet', 'play', 'mock'].includes(key)) out.push(`${where} style has an unknown key "${key}" (use bet, play, mock)`);
  }
  for (const key of ['bet', 'play'] as const) {
    const rules = st[key];
    if (rules === undefined) continue;
    if (!Array.isArray(rules) || rules.some((r) => typeof r !== 'string' || !r.trim())) {
      out.push(`${where} style.${key} must be a list of non-empty strings`);
    }
  }
  if (st.mock !== undefined && (typeof st.mock !== 'string' || !(st.mock in BOT_FACTORIES))) {
    out.push(`${where} style.mock must be one of: ${Object.keys(BOT_FACTORIES).join(', ')}`);
  }
  return out;
}

/** Mock bots handed out round-robin to seats whose style names none. */
const DEFAULT_MOCK_KINDS = ['basic', 'random', 'never-bust', 'mimic-dealer'];

/** Seat mock bots for LLM_BACKEND=mock: each seat's style.mock, else round-robin. */
export function useMockModels(cfg: SeatsConfig): SeatsConfig {
  let i = 0;
  return {
    ...cfg,
    dealer: { ...cfg.dealer, model: 'mock:basic' },
    seats: cfg.seats.map((s) =>
      s.human ? s : { ...s, model: `mock:${s.style?.mock ?? DEFAULT_MOCK_KINDS[i++ % DEFAULT_MOCK_KINDS.length]}` },
    ),
  };
}

/** Every model the config refers to. */
export function configuredModels(cfg: SeatsConfig): string[] {
  const models = new Set<string>([cfg.dealer.model]);
  for (const s of cfg.seats) if (!s.human) models.add(s.model);
  return [...models];
}
