// Pick an LLM backend by name.
//
//   llamacpp (default)  llama.cpp router started with `npm run llm`
//   ollama              a running Ollama server
//   openai              any OpenAI-compatible server: set LLM_URL (and LLM_API_KEY if needed),
//                       e.g. LM Studio at http://127.0.0.1:1234/v1 or mlx_lm.server
//   mock                offline mock bots

import { llamaBaseUrl } from '../models';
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
      return new MockProvider({ seed: opts.seed });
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
      return '';
  }
}
