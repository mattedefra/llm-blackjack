// Fitting the cast to whatever models a server has: lobby picks, auto-fill for seats
// whose model is missing, and saving the result to config/seats.local.json.
// Seats are keyed by seat number; 0 is the dealer.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paramBillions, rankModels } from './agents/detect';
import { CONFIG_DIR, type SeatsConfig, seatsConfigPath } from './config';

export const DEALER_SEAT = 0;
export const LOCAL_SEATS_PATH = join(CONFIG_DIR, 'seats.local.json');

export function hasModel(available: readonly string[], model: string): boolean {
  return available.includes(model) || available.includes(`${model}:latest`);
}

/** Every seat's model by seat number (0 = dealer). */
export function seatModels(cfg: SeatsConfig): Map<number, string> {
  const out = new Map<number, string>([[DEALER_SEAT, cfg.dealer.model]]);
  for (const s of cfg.seats) if (!s.human) out.set(s.seat, s.model);
  return out;
}

/** Set models by seat number. Unknown seat numbers are ignored. */
export function withModels(cfg: SeatsConfig, models: ReadonlyMap<number, string>): SeatsConfig {
  const pick = (n: number, current: string) => models.get(n) ?? current;
  return {
    ...cfg,
    dealer: { ...cfg.dealer, model: pick(DEALER_SEAT, cfg.dealer.model) },
    seats: cfg.seats.map((s) => (s.human ? s : { ...s, model: pick(s.seat, s.model) })),
  };
}

/**
 * Give every seat whose model the server lacks one it has: small models first, each
 * model used once before any is reused, so a varied library makes a varied table.
 * Models over 14B are only used when the server has nothing smaller.
 * Returns the new config and the seat numbers that were filled.
 */
export function fillMissingModels(cfg: SeatsConfig, available: readonly string[]): { cfg: SeatsConfig; picked: number[] } {
  const ranked = rankModels([...available]);
  // Big models (over 14B) are slow at a table of five; seat them only if nothing smaller exists.
  const small = ranked.filter((m) => (paramBillions(m) ?? 0) <= 14);
  const pool = small.length ? small : ranked;
  if (!pool.length) return { cfg, picked: [] };
  const current = seatModels(cfg);
  const uses = new Map<string, number>(pool.map((m) => [m, 0]));
  for (const m of current.values()) if (uses.has(m)) uses.set(m, uses.get(m)! + 1);

  const fills = new Map<number, string>();
  for (const [seat, model] of current) {
    if (hasModel(available, model)) continue;
    // Least-used model; rank order breaks ties.
    let best = pool[0]!;
    for (const m of pool) if (uses.get(m)! < uses.get(best)!) best = m;
    uses.set(best, uses.get(best)! + 1);
    fills.set(seat, best);
  }
  return { cfg: withModels(cfg, fills), picked: [...fills.keys()] };
}

/**
 * Write config/seats.local.json: the current seats file with these models swapped in.
 * Everything else (personas, styles, comments) is copied as is.
 */
export function saveLocalSeats(models: ReadonlyMap<number, string>, source = seatsConfigPath(), dest = LOCAL_SEATS_PATH): string {
  const raw = JSON.parse(readFileSync(source, 'utf8')) as {
    dealer: { model: string };
    seats: { seat: number; human?: boolean; model?: string }[];
  };
  const dealer = models.get(DEALER_SEAT);
  if (dealer) raw.dealer.model = dealer;
  for (const s of raw.seats) {
    const m = models.get(s.seat);
    if (!s.human && m) s.model = m;
  }
  writeFileSync(dest, `${JSON.stringify(raw, null, 2)}\n`);
  return dest;
}
