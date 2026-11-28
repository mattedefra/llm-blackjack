// Runs the live table chat against real models with no cards dealt: you say a few
// lines, then the table is left alone so banter and unhinged lines show up.
//   npx tsx scripts/chat-demo.ts [--seconds 90] [--unhinged 0.3]
import { parseArgs } from 'node:util';
import { DEFAULT_RULES } from '../server/engine/rules';
import { createProvider } from '../server/agents/providers';
import { loadSeatsConfig } from '../server/config';
import { Table } from '../server/table';

const { values } = parseArgs({ options: { seconds: { type: 'string', default: '90' }, unhinged: { type: 'string' }, backend: { type: 'string' } } });
const seats = loadSeatsConfig();
const chat = { ...(seats.chat || {}), idleSeconds: 12, perMinute: 10, ...(values.unhinged ? { unhinged: Number(values.unhinged) } : {}) };
const human = { bet: async () => 10, insurance: async () => false, play: async () => 'stand' as const };
const t0 = Date.now();
const table = new Table({
  rules: DEFAULT_RULES,
  seats,
  provider: createProvider(values.backend ?? process.env.LLM_BACKEND ?? 'llamacpp'),
  human,
  chat,
  onEvent: (e) => {
    if (e.type === 'chat') console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${e.line.speaker}: ${e.line.text}`);
  },
});
table.startChatter();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
table.humanSay('Evening all. Who here is actually winning?');
await wait(15_000);
table.humanSay('Tiff, is that a sash? Are you a pageant queen or something?');
await wait(15_000);
table.humanSay('Marco, be honest, is this shoe rigged?');
await wait(Number(values.seconds) * 1000 - 30_000);
table.stopChatter();
process.exit(0);
