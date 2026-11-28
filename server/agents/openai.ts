// OpenAI-compatible provider: llama.cpp's llama-server (the default backend),
// LM Studio, mlx_lm.server, or anything else that speaks /v1/chat/completions.
// Decisions use `response_format: json_schema`, which llama-server enforces with a grammar.

import { type DecideRequest, type DecideResponse, type LLMProvider, parseJsonLoose } from './provider';

export interface OpenAICompatibleOptions {
  /** Base URL including /v1, e.g. http://127.0.0.1:8089/v1 */
  baseUrl: string;
  apiKey?: string;
  name?: string;
}

interface ChatCompletion {
  choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
  error?: { message?: string } | string;
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;

  constructor(opts: OpenAICompatibleOptions) {
    this.name = opts.name ?? 'openai-compatible';
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.headers = { 'content-type': 'application/json' };
    if (opts.apiKey) this.headers.authorization = `Bearer ${opts.apiKey}`;
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/models`, { headers: this.headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`${this.baseUrl}/models returned HTTP ${res.status}`);
    const body = (await res.json()) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => m.id).sort();
  }

  async decide<T>(req: DecideRequest): Promise<DecideResponse<T>> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const body = {
      model: req.model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      temperature: req.temperature ?? 0.8,
      stream: false,
      response_format: { type: 'json_schema', json_schema: { name: 'decision', strict: true, schema: req.schema } },
    };

    try {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      const text = await res.text();
      let parsedBody: ChatCompletion | null = null;
      try {
        parsedBody = JSON.parse(text) as ChatCompletion;
      } catch {
        parsedBody = null;
      }
      if (!res.ok || !parsedBody || parsedBody.error) {
        const e = parsedBody?.error;
        const msg = typeof e === 'string' ? e : e?.message ?? `HTTP ${res.status}: ${text.slice(0, 200)}`;
        return { raw: text, parsed: null, ms: elapsed(), error: `${this.name} error: ${msg}` };
      }
      const content = parsedBody.choices?.[0]?.message?.content ?? '';
      return { raw: content, parsed: parseJsonLoose<T>(content), ms: elapsed() };
    } catch (err) {
      const e = err as Error;
      const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
      const error = timedOut
        ? `timed out after ${req.timeoutMs} ms`
        : `cannot reach ${this.baseUrl} (${(e.cause as Error | undefined)?.message ?? e.message})`;
      return { raw: '', parsed: null, ms: elapsed(), error };
    }
  }
}
