// Simulate N rounds with mock bots and print results.
//
//   npm run sim -- --hands 100000 --bots basic,random,never-bust --seed 1
//   npm run sim -- --hands 5000 --bots basic,mimic-dealer --bankroll   (real $1,000 buy-ins; seats leave when broke)
//   npm run sim -- --hands 1000000 --bots basic --h17                  (rule variants: --h17, --6to5, --no-surrender, --no-das)

import { parseArgs } from 'node:util';
import { Shoe, createRng } from '../server/engine/cards';
import { Round } from '../server/engine/round';
import { makeRules, maxBetFor } from '../server/engine/rules';
import { BOT_FACTORIES, type Bot } from '../server/agents/mock';
import { playRoundWithBots } from '../server/agents/runBots';

const { values } = parseArgs({
  options: {
    hands: { type: 'string', default: '100000' },
    bots: { type: 'string', default: 'basic' },
    seed: { type: 'string', default: String(Date.now() % 1e9) },
    bankroll: { type: 'boolean', default: false },
    h17: { type: 'boolean', default: false },
    '6to5': { type: 'boolean', default: false },
    'no-surrender': { type: 'boolean', default: false },
    'no-das': { type: 'boolean', default: false },
  },
});

const rounds = Number(values.hands);
const seed = Number(values.seed);
const rules = makeRules({
  dealerHitsSoft17: values.h17,
  blackjackPayout: values['6to5'] ? 1.2 : 1.5,
  lateSurrender: !values['no-surrender'],
  doubleAfterSplit: !values['no-das'],
});

const rng = createRng(seed);
const shoe = Shoe.create({ decks: rules.decks, penetration: rules.penetration, rng });

interface Stats {
  bot: Bot;
  chips: number;
  rounds: number;
  initialWagered: number;
  totalWagered: number;
  net: number;
  sumSq: number; // of per-round net / initial bet, for the confidence interval
  hands: number;
  wins: number;
  losses: number;
  pushes: number;
  blackjacks: number;
  busts: number;
  doubles: number;
  doubleWins: number;
  splits: number;
  surrenders: number;
  insurance: number;
  brokeAt: number | null;
}

const botNames = values.bots.split(',').map((s) => s.trim()).filter(Boolean);
const seats: Stats[] = botNames.map((name) => {
  const factory = BOT_FACTORIES[name];
  if (!factory) throw new Error(`Unknown bot "${name}". Known: ${Object.keys(BOT_FACTORIES).join(', ')}`);
  return {
    bot: factory(rng),
    chips: values.bankroll ? rules.buyIn : Number.MAX_SAFE_INTEGER,
    rounds: 0, initialWagered: 0, totalWagered: 0, net: 0, sumSq: 0,
    hands: 0, wins: 0, losses: 0, pushes: 0, blackjacks: 0, busts: 0,
    doubles: 0, doubleWins: 0, splits: 0, surrenders: 0, insurance: 0, brokeAt: null,
  };
});
const ids = seats.map((_, i) => `seat${i + 1}`);

const started = performance.now();
let played = 0;
for (let n = 0; n < rounds; n++) {
  const active = seats.map((s, i) => ({ s, id: ids[i]! })).filter(({ s }) => s.brokeAt === null);
  if (active.length === 0) break;

  const round = new Round(rules, shoe, active.map(({ s, id }) => ({ id, chips: s.chips })));
  playRoundWithBots(round, Object.fromEntries(active.map(({ s, id }) => [id, s.bot])));
  played++;

  for (const r of round.results()) {
    const s = seats[ids.indexOf(r.seatId)]!;
    s.chips = r.chips;
    s.rounds++;
    s.initialWagered += r.initialBet;
    s.totalWagered += r.totalWagered;
    s.net += r.net;
    s.sumSq += (r.net / r.initialBet) ** 2;
    if (r.insuranceCost > 0) s.insurance++;
    if (r.hands.length > 1) s.splits += r.hands.length - 1;
    for (const h of r.hands) {
      s.hands++;
      if (h.result === 'win' || h.result === 'blackjack') s.wins++;
      else if (h.result === 'push') s.pushes++;
      else s.losses++;
      if (h.result === 'blackjack') s.blackjacks++;
      if (h.result === 'bust') s.busts++;
      if (h.result === 'surrender') s.surrenders++;
      if (h.doubled) {
        s.doubles++;
        if (h.result === 'win') s.doubleWins++;
      }
    }
    if (values.bankroll && maxBetFor(s.chips, rules) === 0) s.brokeAt = s.rounds;
  }
  shoe.reshuffleIfNeeded();
}
const seconds = (performance.now() - started) / 1000;

// ---------------------------------------------------------------------------
// Report

const pct = (x: number, d = 2) => `${(x * 100).toFixed(d)}%`;
const money = (x: number) => `${x < 0 ? '-' : ''}$${Math.abs(x).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

const ruleLine = [
  `${rules.decks}D`,
  rules.dealerHitsSoft17 ? 'H17' : 'S17',
  rules.blackjackPayout === 1.5 ? '3:2' : `BJ pays ${rules.blackjackPayout}`,
  rules.doubleAfterSplit ? 'DAS' : 'no DAS',
  rules.lateSurrender ? 'LS' : 'no surrender',
  `${Math.round(rules.penetration * 100)}% pen`,
].join(', ');

console.log(`\nLLM Blackjack simulation: ${played.toLocaleString()} rounds, ${seats.length} seat(s), seed ${seed}`);
console.log(`Rules: ${ruleLine}. ${shoe.shuffles} shuffles. ${seconds.toFixed(1)}s (${Math.round(played / seconds).toLocaleString()} rounds/s)\n`);

const table = seats.map((s, i) => {
  const mean = s.net / s.initialWagered; // per unit of initial bet (flat betting assumed for the CI)
  const variance = s.sumSq / s.rounds - (s.net / s.rounds / (s.initialWagered / s.rounds)) ** 2;
  const ci = 1.96 * Math.sqrt(Math.max(variance, 0) / s.rounds);
  return {
    seat: i + 1,
    bot: s.bot.name,
    rounds: s.rounds,
    net: money(s.net),
    'house edge': `${pct(-mean, 3)} ± ${pct(ci, 3)}`,
    'ROI (all $)': pct(s.net / s.totalWagered, 3),
    'W/L/P': `${pct(s.wins / s.hands, 1)} / ${pct(s.losses / s.hands, 1)} / ${pct(s.pushes / s.hands, 1)}`,
    BJ: s.blackjacks,
    busts: s.busts,
    'dbl (won)': `${s.doubles} (${s.doubles ? pct(s.doubleWins / s.doubles, 0) : '-'})`,
    splits: s.splits,
    surr: s.surrenders,
    ins: s.insurance,
    ...(values.bankroll ? { chips: money(s.chips), broke: s.brokeAt ?? '-' } : {}),
  };
});
console.table(table);
console.log('house edge = -net / initial bets (95% CI). ROI = net / everything wagered incl. doubles and splits.\n');
