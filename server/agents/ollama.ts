// Ollama provider: GET /api/tags and POST /api/chat with a JSON-schema `format`.

import { type DecideRequest, type DecideResponse, type LLMProvider, parseJsonLoose } from './provider';

export interface OllamaOptions {
  baseUrl?: string;
  keepAlive?: string;
}

interface ChatResponse {
  message?: { content?: string; thinking?: string };
  error?: string;
}

export class OllamaProvider implements LLMProvider {
  readonly name = 'ollama';
  private readonly baseUrl: string;
  private readonly keepAlive: string;
  /** Models that rejected the `think` option; we stop sending it to them. */
  private readonly noThink = new Set<string>();

  constructor(opts: OllamaOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? process.env.OLLAMA_HOST ?? 'http://localhost:11434').replace(/\/$/, '');
    if (!/^https?:\/\//.test(this.baseUrl)) this.baseUrl = `http://${this.baseUrl}`;
    this.keepAlive = opts.keepAlive ?? '30m';
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Ollama /api/tags returned HTTP ${res.status}`);
    const body = (await res.json()) as { models?: { name: string }[] };
    return (body.models ?? []).map((m) => m.name).sort();
  }

  async decide<T>(req: DecideRequest): Promise<DecideResponse<T>> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);

    const send = async (withThink: boolean) => {
      const body: Record<string, unknown> = {
        model: req.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        format: req.schema,
        stream: false,
        keep_alive: this.keepAlive,
        options: { temperature: req.temperature ?? 0.8 },
      };
      if (withThink && req.think !== undefined) body.think = req.think;
      return fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
    };

    try {
      let res = await send(!this.noThink.has(req.model));
      let text = await res.text();
      // Older Ollama versions or non-thinking models may refuse the `think` option.
      if (!res.ok && req.think !== undefined && /think/i.test(text)) {
        this.noThink.add(req.model);
        res = await send(false);
        text = await res.text();
      }
      if (!res.ok) {
        const msg = safeError(text) ?? `HTTP ${res.status}`;
        return { raw: text, parsed: null, ms: elapsed(), error: `Ollama error: ${msg}` };
      }
      const body = JSON.parse(text) as ChatResponse;
      if (body.error) return { raw: text, parsed: null, ms: elapsed(), error: `Ollama error: ${body.error}` };
      const content = body.message?.content ?? '';
      return { raw: content, parsed: parseJsonLoose<T>(content), ms: elapsed() };
    } catch (err) {
      const e = err as Error;
      const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
      const error = timedOut
        ? `timed out after ${req.timeoutMs} ms`
        : `cannot reach Ollama at ${this.baseUrl} (${(e.cause as Error | undefined)?.message ?? e.message})`;
      return { raw: '', parsed: null, ms: elapsed(), error };
    }
  }
}

function safeError(text: string): string | null {
  try {
    return (JSON.parse(text) as { error?: string }).error ?? null;
  } catch {
    return text.slice(0, 200) || null;
  }
}
