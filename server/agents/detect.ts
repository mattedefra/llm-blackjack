// Find a local LLM server without any configuration: probe the ports the common
// runtimes use, list their models, and pick the server with the most chat models.

import { llamaBaseUrl } from '../models';

export type ServerKind = 'ollama' | 'openai';

export interface Candidate {
  label: string;
  kind: ServerKind;
  /** Ollama: the host root. OpenAI-compatible: the base URL including /v1. */
  baseUrl: string;
}

export interface DetectedServer extends Candidate {
  /** Every model the server lists. */
  models: string[];
  /** The ones that look like chat models (no embedding, reranker, speech or image models). */
  chat: string[];
}

/** In probe order; on a tie the earlier one wins. */
export function candidates(): Candidate[] {
  const ollama = (process.env.OLLAMA_HOST ?? 'http://localhost:11434').replace(/\/$/, '');
  const list: Candidate[] = [
    { label: 'llama.cpp router (npm run llm)', kind: 'openai', baseUrl: llamaBaseUrl() },
    { label: 'Ollama', kind: 'ollama', baseUrl: /^https?:\/\//.test(ollama) ? ollama : `http://${ollama}` },
    { label: 'LM Studio', kind: 'openai', baseUrl: 'http://127.0.0.1:1234/v1' },
    { label: 'llama-server / mlx_lm / LocalAI', kind: 'openai', baseUrl: 'http://127.0.0.1:8080/v1' },
    { label: 'vLLM', kind: 'openai', baseUrl: 'http://127.0.0.1:8000/v1' },
    { label: 'Jan', kind: 'openai', baseUrl: 'http://127.0.0.1:1337/v1' },
    { label: 'text-generation-webui', kind: 'openai', baseUrl: 'http://127.0.0.1:5000/v1' },
    { label: 'KoboldCpp', kind: 'openai', baseUrl: 'http://127.0.0.1:5001/v1' },
    { label: 'GPT4All', kind: 'openai', baseUrl: 'http://127.0.0.1:4891/v1' },
  ];
  const seen = new Set<string>();
  return list.filter((c) => !seen.has(c.baseUrl) && seen.add(c.baseUrl));
}

const NOT_CHAT = /(embed|rerank|bge-|\be5-|gte-|minilm|whisper|tts|speech|clip|siglip|moderation|guard|stable-diffusion|flux|sdxl|dall-e)/i;

export function chatModels(models: string[]): string[] {
  return models.filter((m) => !NOT_CHAT.test(m));
}

/** Parameter count in billions from the model name ("qwen3:4b", "Llama-3.2-3B", "gemma-4-E2B"), or null. */
export function paramBillions(model: string): number | null {
  const m = /(?:^|[^a-z0-9.])(?:e|a)?(\d+(?:\.\d+)?)b(?![a-z])/i.exec(model.replace(/[:_]/g, '-'));
  return m ? Number(m[1]) : null;
}

/**
 * Chat models in the order to seat them: small, fast models first (they're what the
 * prompts are tuned for), names without a size next, models over 14B last.
 */
export function rankModels(models: string[]): string[] {
  const score = (m: string) => {
    const b = paramBillions(m);
    if (b === null) return 10;
    return b > 14 ? 100 + b : b;
  };
  return chatModels(models)
    .map((m, i) => ({ m, i, s: score(m) }))
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.m);
}

async function listModels(c: Candidate, timeoutMs: number): Promise<string[] | null> {
  try {
    const url = c.kind === 'ollama' ? `${c.baseUrl}/api/tags` : `${c.baseUrl}/models`;
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const body = (await res.json()) as { models?: { name: string }[]; data?: { id: string }[] };
    const names = c.kind === 'ollama' ? body.models?.map((m) => m.name) : body.data?.map((m) => m.id);
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string').sort() : null;
  } catch {
    return null;
  }
}

/** Probe every candidate in parallel; servers that answer, in probe order. */
export async function detectServers(list: Candidate[] = candidates(), timeoutMs = 600): Promise<DetectedServer[]> {
  const results = await Promise.all(list.map(async (c) => ({ c, models: await listModels(c, timeoutMs) })));
  return results
    .filter((r): r is { c: Candidate; models: string[] } => r.models !== null)
    .map(({ c, models }) => ({ ...c, models, chat: chatModels(models) }));
}

/** The server with the most chat models; probe order breaks ties. Null if none has any. */
export function pickServer(servers: DetectedServer[]): DetectedServer | null {
  let best: DetectedServer | null = null;
  for (const s of servers) if (s.chat.length && (!best || s.chat.length > best.chat.length)) best = s;
  return best;
}
