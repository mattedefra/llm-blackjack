// The local model registry (config/models.json) and the llama.cpp router presets built from it.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR, PROJECT_ROOT } from './config';

export interface ModelEntry {
  id: string;
  lab: string;
  repo: string;
  file: string;
  gb: number;
  /** Extra llama-server flags for this model (no leading dashes). */
  args?: Record<string, string | number | boolean>;
}

export interface LlamaServerSettings {
  host: string;
  port: number;
  modelsMax: number;
  memoryMarginMiB: number;
  defaults: Record<string, string | number | boolean>;
}

export interface ModelRegistry {
  server: LlamaServerSettings;
  models: ModelEntry[];
}

export const MODELS_DIR = join(PROJECT_ROOT, 'models');

export function loadModelRegistry(path = join(CONFIG_DIR, 'models.json')): ModelRegistry {
  return JSON.parse(readFileSync(path, 'utf8')) as ModelRegistry;
}

export function modelPath(m: ModelEntry): string {
  return join(MODELS_DIR, m.file);
}

export function isDownloaded(m: ModelEntry): boolean {
  return existsSync(modelPath(m));
}

export function llamaBaseUrl(reg: ModelRegistry = loadModelRegistry()): string {
  const port = Number(process.env.LLAMA_PORT ?? reg.server.port);
  return process.env.LLAMA_URL ?? `http://${reg.server.host}:${port}/v1`;
}

/** INI presets for `llama-server --models-preset`: a [*] section plus one per downloaded model. */
export function buildPresetsIni(reg: ModelRegistry, models: ModelEntry[]): string {
  const line = (k: string, v: string | number | boolean) => `${k} = ${v}`;
  const out = ['; Generated from config/models.json by `npm run llm`. Do not edit.', '[*]'];
  for (const [k, v] of Object.entries(reg.server.defaults)) out.push(line(k, v));
  for (const m of models) {
    out.push('', `[${m.id}]`, line('model', modelPath(m)));
    for (const [k, v] of Object.entries(m.args ?? {})) out.push(line(k, v));
  }
  return `${out.join('\n')}\n`;
}
