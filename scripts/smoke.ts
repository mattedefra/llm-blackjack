// Smoke test: send one play decision to each configured model and report
// response time and validity.
//
//   npm run smoke                           the table's models on whatever local server is running
//                                           (seats whose model it lacks get one it has, as in the browser)
//   npm run smoke -- qwen3.5-4b lfm3-1.7b   specific models
//   npm run smoke -- --backend ollama       another backend

import { parseArgs } from 'node:util';
import { parseCard, parseCards } from '../server/engine/cards';
import { DEFAULT_RULES } from '../server/engine/rules';
import { Agent } from '../server/agents/agent';
import { BACKENDS, type Backend, backendHint, createProvider, resolveProvider } from '../server/agents/providers';
import type { TableSnapshot } from '../server/agents/prompts';
import { configuredModels, loadSeatsConfig } from '../server/config';
import { fillMissingModels } from '../server/seating';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    timeout: { type: 'string', default: '60000' },
    think: { type: 'boolean' },
    backend: { type: 'string' },
  },
});

const picked = values.backend
  ? { provider: createProvider(values.backend as Backend), backend: values.backend as Backend }
  : await resolveProvider();
const { provider, backend } = picked;
if (!BACKENDS.includes(backend) || backend === 'mock') {
  console.error(values.backend ? `Pick a real backend: ${BACKENDS.filter((b) => b !== 'mock').join(', ')}` : `No local model server found. ${backendHint('mock')}`);
  process.exit(1);
}
let cfg = loadSeatsConfig();

let installed: string[] = [];
try {
  installed = await provider.listModels();
} catch (err) {
  console.error(`Can't reach the ${provider.name} server: ${(err as Error).message}\n${backendHint(backend)}`);
  process.exit(1);
}
if (!process.env.LLM_MODEL) cfg = fillMissingModels(cfg, installed).cfg;
const models = positionals.length ? positionals : configuredModels(cfg);

const hand = parseCards('10H 6C');
const up = parseCard('KS');
const snap: TableSnapshot = {
  rules: DEFAULT_RULES,
  handNumber: 1,
  shoe: { remaining: 290, total: 312 },
  dealerName: 'Marco',
  dealerCards: [up, null],
  seats: [{ seatNo: 1, name: 'Tester', isSelf: true, isHuman: false, chips: 950, bet: 50, insurance: 0, hands: [{ cards: hand, bet: 50, doubled: false, surrendered: false, fromSplit: false }] }],
  chat: [],
  myRecentResults: [],
};

console.log(`Smoke test (${provider.name}): hard 16 vs dealer K, legal: hit, stand, surrender\n`);
let failures = 0;
for (const model of models) {
  if (!installed.includes(model) && !installed.includes(`${model}:latest`)) {
    console.log(`✗ ${model.padEnd(24)} not available on the ${provider.name} server`);
    failures++;
    continue;
  }
  const agent = new Agent(
    { name: 'Tester', model, persona: 'A regular player.', chattiness: 1, role: 'player', think: values.think ?? cfg.defaults?.think },
    provider,
    { timeoutMs: Number(values.timeout) },
  );
  // Two calls: the first includes model load time, the second shows warm latency.
  const cold = await agent.play(snap, 0, 1, ['hit', 'stand', 'surrender'], hand, up);
  const warm = await agent.play(snap, 0, 1, ['hit', 'stand', 'surrender'], hand, up);
  for (const [label, d] of [['cold', cold], ['warm', warm]] as const) {
    const ok = !d.blunder;
    if (!ok) failures++;
    const status = ok ? (d.attempts > 1 ? '~' : '✓') : '✗';
    const detail = ok ? `${d.value}${d.attempts > 1 ? ' (after retry)' : ''}${d.say ? `  “${d.say}”` : ''}` : `FAILED: ${d.problem}`;
    console.log(`${status} ${model.padEnd(24)} ${label} ${`${(d.ms / 1000).toFixed(1)}s`.padStart(6)}  ${detail}`);
  }
}
process.exit(failures ? 1 : 0);
