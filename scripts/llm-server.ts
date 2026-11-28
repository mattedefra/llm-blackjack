// Start llama.cpp's router server for every downloaded model in config/models.json.
// One process, one port; models load on first use and stay resident (up to modelsMax).
//
//   npm run llm

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../server/config';
import { buildPresetsIni, isDownloaded, loadModelRegistry } from '../server/models';

const reg = loadModelRegistry();
const ready = reg.models.filter(isDownloaded);
const missing = reg.models.filter((m) => !isDownloaded(m));

if (spawnSync('llama-server', ['--version']).error) {
  console.error('llama-server not found. Install it with: brew install llama.cpp');
  process.exit(1);
}
if (ready.length === 0) {
  console.error('No models downloaded yet. Run: npm run models:download');
  process.exit(1);
}

mkdirSync(DATA_DIR, { recursive: true });
const presets = join(DATA_DIR, 'llama-presets.ini');
writeFileSync(presets, buildPresetsIni(reg, ready));

const { host, port, modelsMax, memoryMarginMiB } = reg.server;
console.log(`llama.cpp router on http://${host}:${port}/v1 with ${ready.length} models (up to ${modelsMax} loaded at once):`);
for (const m of ready) console.log(`  ${m.id.padEnd(18)} ${m.lab.padEnd(10)} ${m.gb.toFixed(2)} GB`);
if (missing.length) console.log(`Not downloaded (skipped): ${missing.map((m) => m.id).join(', ')}`);

const args = [
  '--models-preset', presets,
  '--models-max', String(modelsMax),
  '--models-memory-margin', String(memoryMarginMiB),
  '--host', host,
  '--port', String(port),
  '--no-webui',
];
const child = spawn('llama-server', args, { stdio: 'inherit' });
const stop = () => child.kill('SIGINT');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
