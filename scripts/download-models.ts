// Download the GGUF files listed in config/models.json into models/.
// Resumes partial downloads and skips files that are already complete.
//
//   npm run models:download                 all models
//   npm run models:download -- qwen3.5-4b   only these ids

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR, PROJECT_ROOT } from '../server/config';

interface ModelEntry {
  id: string;
  lab: string;
  repo: string;
  file: string;
  gb: number;
}

const { models } = JSON.parse(readFileSync(join(CONFIG_DIR, 'models.json'), 'utf8')) as { models: ModelEntry[] };
const wanted = process.argv.slice(2);
const list = wanted.length ? models.filter((m) => wanted.includes(m.id)) : models;
const dir = join(PROJECT_ROOT, 'models');
mkdirSync(dir, { recursive: true });

let failed = 0;
for (const m of list) {
  const dest = join(dir, m.file);
  if (existsSync(dest)) {
    console.log(`✓ ${m.id}: already downloaded (${(statSync(dest).size / 1e9).toFixed(2)} GB)`);
    continue;
  }
  const url = `https://huggingface.co/${m.repo}/resolve/main/${encodeURIComponent(m.file)}`;
  console.log(`↓ ${m.id}: ${m.repo}/${m.file} (~${m.gb} GB)`);
  const part = `${dest}.part`;
  // curl: follow redirects, resume (-C -), fail on HTTP errors, retry flaky connections.
  const r = spawnSync('curl', ['-L', '-C', '-', '--fail', '--retry', '3', '-sS', '-o', part, url], { stdio: 'inherit' });
  if (r.status === 0) {
    renameSync(part, dest);
    console.log(`✓ ${m.id}: done (${(statSync(dest).size / 1e9).toFixed(2)} GB)`);
  } else {
    failed++;
    console.log(`✗ ${m.id}: download failed (curl exit ${r.status}); rerun to resume`);
  }
}
process.exit(failed ? 1 : 0);
