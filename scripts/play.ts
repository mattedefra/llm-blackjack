// Play rounds in the terminal with local models (no human seat yet).
//
//   npm run play                       one round on whatever local model server is running
//                                      (Ollama, LM Studio, npm run llm, ...)
//   npm run play -- --rounds 5         five rounds
//   npm run play -- --backend ollama   use Ollama (or: openai with LLM_URL set, e.g. LM Studio)
//   npm run play -- --mock             offline: mock bots instead of real models
//   npm run play -- --delay 800        at least 800 ms between actions
//   npm run play -- --verbose          also print rejected answers and retries

import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { type Card, cardToString } from '../server/engine/cards';
import { describeHand } from '../server/engine/hand';
import type { RoundEvent } from '../server/engine/round';
import { DEFAULT_RULES } from '../server/engine/rules';
import { jsonlDebugSink } from '../server/agents/debugLog';
import type { LLMProvider } from '../server/agents/provider';
import { BACKENDS, type Backend, backendHint, createProvider, resolveProvider } from '../server/agents/providers';
import { DATA_DIR, configuredModels, loadSeatsConfig, useMockModels } from '../server/config';
import { fillMissingModels } from '../server/seating';
import { Table, type TableEvent } from '../server/table';

const { values } = parseArgs({
  options: {
    rounds: { type: 'string', default: '1' },
    mock: { type: 'boolean', default: false },
    backend: { type: 'string' },
    seed: { type: 'string' },
    delay: { type: 'string', default: '0' },
    timeout: { type: 'string', default: '30000' },
    seats: { type: 'string' },
    verbose: { type: 'boolean', default: false },
  },
});

// ---------------------------------------------------------------------------
// Terminal styling

const tty = process.stdout.isTTY;
const c = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = c('2');
const bold = c('1');
const red = c('31');
const green = c('32');
const yellow = c('33');
const cyan = c('36');
const magenta = c('35');
const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
const cards = (cs: readonly Card[]) => cs.map(cardToString).join(' ');
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

// ---------------------------------------------------------------------------

async function main() {
  let seatsConfig = loadSeatsConfig(values.seats);
  let provider: LLMProvider;

  const resolved = values.mock || values.backend ? null : await resolveProvider();
  if (resolved?.fallback) console.error(yellow('No local model server found, so mock bots are playing.'));
  const backend = (values.mock ? 'mock' : values.backend ?? resolved!.backend) as Backend;
  if (!BACKENDS.includes(backend)) {
    console.error(red(`Unknown backend "${backend}". Use one of: ${BACKENDS.join(', ')}`));
    process.exit(1);
  }

  if (backend === 'mock') {
    provider = createProvider('mock', { seed: Number(values.seed ?? 1) });
    seatsConfig = useMockModels(seatsConfig);
  } else {
    provider = resolved?.provider ?? createProvider(backend);
    let installed: string[];
    try {
      installed = await provider.listModels();
    } catch (err) {
      console.error(red(`Can't reach the ${provider.name} server: ${(err as Error).message}`));
      console.error(`${backendHint(backend)} Or run offline with \`npm run play -- --mock\`.`);
      process.exit(1);
    }
    if (!process.env.LLM_MODEL) seatsConfig = fillMissingModels(seatsConfig, installed).cfg;
    const missing = configuredModels(seatsConfig).filter((m) => !installed.includes(m) && !installed.includes(`${m}:latest`));
    if (missing.length) {
      console.error(red(`The ${provider.name} server doesn't have these models from the seats config: ${missing.join(', ')}`));
      console.error(
        backend === 'llamacpp'
          ? 'Add them to config/models.json, run `npm run models:download`, then restart `npm run llm`.'
          : 'Install them on that server, or seat your own with LLM_MODEL=<name> (see SETUP.md).',
      );
      console.error(`Available: ${installed.join(', ') || '(none)'}`);
      process.exit(1);
    }
  }

  const debugPath = join(DATA_DIR, 'debug.jsonl');
  const table = new Table({
    rules: DEFAULT_RULES,
    seats: seatsConfig,
    provider,
    seed: values.seed ? Number(values.seed) : undefined,
    timeoutMs: Number(values.timeout),
    minActionDelayMs: Number(values.delay),
    debug: jsonlDebugSink(debugPath),
  });

  // Track cards per seat from engine events, for display.
  const hands = new Map<string, Card[][]>();
  let dealer: (Card | null)[] = [];
  const name = (id: string) => table.player(id).name;
  const pad = (s: string, n = 8) => s.padEnd(n);

  const print = (e: TableEvent) => {
    switch (e.type) {
      case 'roundStart':
        hands.clear();
        dealer = [];
        console.log(`\n${bold(`━━━ Hand #${e.handNumber}`)} ${dim(`· ${table.shoe.remaining} cards in the shoe`)} ${bold('━━━')}`);
        break;
      case 'decision': {
        const who = pad(name(e.seatId));
        const t = dim(`(${secs(e.ms)}${e.attempts > 1 ? `, ${e.attempts} tries` : ''})`);
        if (e.kind === 'bet') console.log(`  ${who} bets ${bold(money(e.value as number))} ${t}`);
        if (e.kind === 'insurance') console.log(`  ${who} ${e.value ? 'takes insurance' : 'declines insurance'} ${t}`);
        if (e.kind === 'play') console.log(`  ${who} ${cyan('→')} ${bold(String(e.value))} ${t}`);
        if (e.blunder) console.log(`  ${red(`  ⚠ blunder: ${e.problem ?? 'invalid answer'}; fallback applied`)}`);
        else if (values.verbose && e.attempts > 1) console.log(`  ${yellow(`  retried after: ${e.problem}`)}`);
        break;
      }
      case 'chat': {
        const color = e.line.kind === 'dealer' ? magenta : green;
        const label = e.line.kind === 'dealer' ? `${e.line.speaker} (dealer)` : e.line.speaker;
        console.log(`  ${color(`💬 ${label}: “${e.line.text}”`)}`);
        break;
      }
      case 'engine':
        onEngine(e.event);
        break;
      case 'roundEnd':
        console.log(dim('  ── results ──'));
        for (const s of e.summaries) {
          const net = s.net > 0 ? green(`+${money(s.net)}`) : s.net < 0 ? red(money(s.net)) : dim('±$0');
          console.log(`  ${pad(s.name)} ${net.padEnd(tty ? 18 : 9)} ${dim(s.text)}  ${dim('chips')} ${money(s.chips)}`);
        }
        break;
      case 'seatLeft':
        console.log(yellow(`  ${e.name} is out of chips and leaves the table.`));
        break;
      case 'shuffle':
        console.log(dim('  (the cut card came out: the dealer shuffles a fresh shoe)'));
        break;
    }
  };

  const onEngine = (ev: RoundEvent) => {
    switch (ev.type) {
      case 'playerCard': {
        const hs = hands.get(ev.seatId) ?? [];
        hands.set(ev.seatId, hs);
        (hs[ev.handIndex] ??= []).push(ev.card);
        const h = hs[ev.handIndex]!;
        // After the initial deal, show each new card as it lands.
        if (dealer.length >= 2) {
          console.log(dim(`  ${pad(name(ev.seatId))}   ${hs.length > 1 ? `hand ${ev.handIndex + 1}: ` : ''}draws ${cardToString(ev.card)} → ${cards(h)} (${describeHand(h)})`));
        }
        break;
      }
      case 'split': {
        const hs = hands.get(ev.seatId)!;
        hs.splice(ev.handIndex + 1, 0, [hs[ev.handIndex]!.pop()!]);
        break;
      }
      case 'dealerCard':
        dealer.push(ev.card);
        if (dealer.length === 2) {
          console.log(`  ${pad('Dealer')} shows ${bold(cardToString(dealer[0]!))} ${dim('+ hole card')}`);
          for (const [id, hs] of hands) console.log(`  ${pad(name(id))} ${cards(hs[0]!)} ${dim(`(${describeHand(hs[0]!)})`)}`);
        } else if (dealer.length > 2) {
          const up = dealer.filter((x): x is Card => !!x);
          console.log(dim(`  ${pad('Dealer')}   draws ${cardToString(ev.card!)} → ${cards(up)} (${describeHand(up)})`));
        }
        break;
      case 'peek':
        if (ev.dealerBlackjack) console.log(red('  Dealer peeks… blackjack!'));
        else console.log(dim('  Dealer peeks: no blackjack.'));
        break;
      case 'reveal':
        dealer[1] = ev.card;
        console.log(`  ${pad('Dealer')} reveals ${bold(cardToString(ev.card))} → ${cards(dealer as Card[])} (${describeHand(dealer as Card[])})`);
        break;
      case 'dealerDone':
        if (ev.bust) console.log(green(`  Dealer busts with ${ev.total}.`));
        break;
    }
  };

  table.on(print);

  const ai = table.players.filter((p) => !p.isHuman);
  console.log(bold('LLM Blackjack: terminal table'));
  console.log(dim(`Dealer: ${table.dealer.name} (${table.dealer.config.model})`));
  for (const p of table.players) console.log(dim(`Seat ${p.seatNo}: ${p.name} (${p.agent?.config.model ?? 'human'})`));
  if (seatsConfig.seats.some((s) => s.human)) console.log(dim('The human seat stays empty in the terminal; it plays in the browser (Milestone 3).'));
  if (!ai.length) {
    console.error(red('No model seats configured.'));
    process.exit(1);
  }

  const started = Date.now();
  const rounds = Number(values.rounds);
  for (let i = 0; i < rounds; i++) {
    const res = await table.playRound();
    if (!res) {
      console.log(yellow('\nEveryone is out of chips. The table is closed.'));
      break;
    }
  }
  console.log(dim(`\nDone in ${secs(Date.now() - started)}. Raw model responses: ${debugPath}`));
}

main().catch((err) => {
  console.error(red(String(err?.stack ?? err)));
  process.exit(1);
});
