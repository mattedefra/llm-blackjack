// Pick an LLM backend by name, or find one on its own (resolveProvider).
//
//   (unset)             auto: probe the usual local ports, use the server with the most
//                       chat models, fall back to mock bots if none answers
//   llamacpp            llama.cpp router started with `npm run llm`
//   ollama              a running Ollama server
//   openai              any OpenAI-compatible server: set LLM_URL (and LLM_API_KEY if needed),
//                       e.g. LM Studio at http://127.0.0.1:1234/v1 or mlx_lm.server
//   mock                offline mock bots

import { llamaBaseUrl } from '../models';
import { type DetectedServer, detectServers, pickServer } from './detect';
import { MockProvider } from './mockProvider';
import { OllamaProvider } from './ollama';
import { OpenAICompatibleProvider } from './openai';
import type { LLMProvider } from './provider';

export const BACKENDS = ['llamacpp', 'ollama', 'openai', 'mock'] as const;
export type Backend = (typeof BACKENDS)[number];

export function defaultBackend(): Backend {
  const env = process.env.LLM_BACKEND as Backend | undefined;
  return env && BACKENDS.includes(env) ? env : 'llamacpp';
}

/** LLM_BACKEND if it names a backend, LLM_URL alone means openai, otherwise null (auto-detect). */
export function explicitBackend(): Backend | null {
  const env = process.env.LLM_BACKEND as Backend | undefined;
  if (env && BACKENDS.includes(env)) return env;
  return process.env.LLM_URL ? 'openai' : null;
}

export interface ResolvedProvider {
  provider: LLMProvider;
  backend: Backend;
  /** True when the server was found by probing rather than configured. */
  auto: boolean;
  /** Auto mode found no server and fell back to mock bots. */
  fallback: boolean;
  /** Every server that answered the probe (auto mode only). */
  servers: DetectedServer[];
  url: string | null;
}

export function providerFor(server: DetectedServer): { provider: LLMProvider; backend: Backend } {
  if (server.kind === 'ollama') return { provider: new OllamaProvider({ baseUrl: server.baseUrl }), backend: 'ollama' };
  const router = server.baseUrl === llamaBaseUrl();
  return {
    provider: new OpenAICompatibleProvider({ baseUrl: server.baseUrl, name: router ? 'llama.cpp' : server.label }),
    backend: router ? 'llamacpp' : 'openai',
  };
}

/** The configured backend, or else the best local server that answers, or else mock bots. */
export async function resolveProvider(opts: { seed?: number } = {}): Promise<ResolvedProvider> {
  const explicit = explicitBackend();
  if (explicit) {
    const url = explicit === 'openai' ? process.env.LLM_URL ?? null : explicit === 'llamacpp' ? llamaBaseUrl() : null;
    return { provider: createProvider(explicit, opts), backend: explicit, auto: false, fallback: false, servers: [], url };
  }
  const servers = await detectServers();
  const best = pickServer(servers);
  if (!best) return { provider: createProvider('mock', opts), backend: 'mock', auto: true, fallback: true, servers, url: null };
  return { ...providerFor(best), auto: true, fallback: false, servers, url: best.baseUrl };
}

export function createProvider(backend: Backend = defaultBackend(), opts: { seed?: number } = {}): LLMProvider {
  switch (backend) {
    case 'llamacpp':
      return new OpenAICompatibleProvider({ baseUrl: llamaBaseUrl(), name: 'llama.cpp' });
    case 'ollama':
      return new OllamaProvider();
    case 'openai': {
      const url = process.env.LLM_URL;
      if (!url) throw new Error('Set LLM_URL to the server base URL, e.g. http://127.0.0.1:1234/v1');
      return new OpenAICompatibleProvider({ baseUrl: url, apiKey: process.env.LLM_API_KEY, name: 'openai-compatible' });
    }
    case 'mock':
      // MOCK_LATENCY_MS makes the mock answer like a slow model (handy for seeing the UI's waiting states).
      return new MockProvider({ seed: opts.seed, latencyMs: Number(process.env.MOCK_LATENCY_MS) || 0 });
  }
}

/** How to start the backend, for error messages. */
export function backendHint(backend: Backend): string {
  switch (backend) {
    case 'llamacpp':
      return 'Start the model server in another terminal with `npm run llm`.';
    case 'ollama':
      return 'Start Ollama with `ollama serve` (or open the Ollama app).';
    case 'openai':
      return 'Check that the server at LLM_URL is running.';
    case 'mock':
      return 'No local model server found, so bots are playing. Start Ollama, LM Studio or `npm run llm`, then rescan.';
  }
}
