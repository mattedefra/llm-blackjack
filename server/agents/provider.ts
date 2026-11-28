// The interface every LLM backend implements (Ollama now; LM Studio or any
// OpenAI-compatible server later).

import type { Card } from '../engine/cards';
import type { Action } from '../engine/rules';

export interface DecideRequest {
  model: string;
  system: string;
  user: string;
  /** JSON schema for the expected answer. Backends that support it enforce it. */
  schema: object;
  timeoutMs: number;
  temperature?: number;
  /** Ask a "thinking" model to think first. Undefined = the backend's default. */
  think?: boolean;
  /**
   * Structured decision context. Real LLMs ignore it (they only get the prompt text);
   * the mock provider uses it to play without parsing prose.
   */
  context?: DecisionContext;
}

export interface DecideResponse<T> {
  /** The raw text the model returned (or an error description). */
  raw: string;
  /** Parsed JSON, or null if the response wasn't valid JSON or the call failed. */
  parsed: T | null;
  ms: number;
  /** Set when the call itself failed: timeout, connection refused, HTTP error. */
  error?: string;
}

export interface LLMProvider {
  readonly name: string;
  listModels(): Promise<string[]>;
  decide<T>(req: DecideRequest): Promise<DecideResponse<T>>;
}

export type DecisionContext =
  | { kind: 'bet'; chips: number; minBet: number; maxBet: number; increment: number }
  | { kind: 'insurance'; cost: number; chips: number; cards: Card[] }
  | { kind: 'play'; cards: Card[]; dealerUp: Card; legal: Action[] }
  | { kind: 'reaction'; net: number; addressed: boolean; dealer: boolean; chat?: 'reply' | 'banter'; wild?: boolean };

/** Extract a JSON object from model output: strips <think> blocks and ``` fences. */
export function parseJsonLoose<T>(text: string): T | null {
  let t = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1]!.trim();
  try {
    return JSON.parse(t) as T;
  } catch {
    // Fall back to the first {...} span.
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(t.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}
