// An Agent is one LLM at the table (a player seat or the dealer's voice).
// It turns a decision into a prompt + schema, calls the provider, validates the
// answer, retries once with the error, and falls back to a safe default.

import type { Card } from '../engine/cards';
import { type Action, validateBet } from '../engine/rules';
import {
  type ChatMode,
  type PlayStyle,
  type TableSnapshot,
  betPrompt,
  chatPrompt,
  betSchema,
  cleanSay,
  dealerSystemPrompt,
  insurancePrompt,
  insuranceSchema,
  playPrompt,
  playSchema,
  playerSystemPrompt,
  reactionPrompt,
  reactionSchema,
} from './prompts';
import type { DecisionContext, LLMProvider } from './provider';

export interface AgentConfig {
  name: string;
  model: string;
  persona: string;
  /** 0–1: probability of getting a reaction call after each round. */
  chattiness: number;
  role: 'player' | 'dealer';
  /** Ask thinking models to think (slow). Undefined = Ollama's default for the model. */
  think?: boolean;
  temperature?: number;
  /** How this seat bets and plays (players only). */
  style?: PlayStyle;
}

export type DecisionKind = 'bet' | 'insurance' | 'play' | 'reaction';

export interface Decision<V> {
  value: V;
  say: string | null;
  /** True when the model's answer couldn't be used and the fallback was applied. */
  blunder: boolean;
  /** Why the fallback was used (or why the first attempt was rejected). */
  problem?: string;
  attempts: number;
  /** Total time spent across attempts. */
  ms: number;
}

export interface DebugEntry {
  at: string;
  agent: string;
  model: string;
  kind: DecisionKind;
  attempt: number;
  ms: number;
  raw: string;
  error?: string;
  rejected?: string;
}

export type DebugSink = (entry: DebugEntry) => void;

type Check<V> = { ok: true; value: V; say: string | null } | { ok: false; error: string };

export class Agent {
  readonly system: string;

  constructor(
    readonly config: AgentConfig,
    private readonly provider: LLMProvider,
    private readonly opts: { timeoutMs?: number; debug?: DebugSink } = {},
  ) {
    this.system =
      config.role === 'dealer'
        ? dealerSystemPrompt(config.name, config.persona, config.chattiness)
        : playerSystemPrompt(config.name, config.persona, config.chattiness, config.style);
  }

  get name(): string {
    return this.config.name;
  }

  bet(snap: TableSnapshot, chips: number, maxBet: number): Promise<Decision<number>> {
    const r = snap.rules;
    return this.ask<{ bet?: unknown; say?: unknown }, number>({
      kind: 'bet',
      user: betPrompt(snap, chips, maxBet, this.config.style),
      schema: betSchema(r.minBet, maxBet, r.betIncrement),
      context: { kind: 'bet', chips, minBet: r.minBet, maxBet, increment: r.betIncrement },
      fallback: r.minBet,
      check: (p) => {
        const bet = toNumber(p.bet);
        if (bet === null) return { ok: false, error: '"bet" must be a number' };
        const err = validateBet(bet, chips, r);
        return err ? { ok: false, error: err } : { ok: true, value: bet, say: cleanSay(p.say) };
      },
    });
  }

  insurance(snap: TableSnapshot, cost: number, chips: number, cards: Card[]): Promise<Decision<boolean>> {
    return this.ask<{ insurance?: unknown; say?: unknown }, boolean>({
      kind: 'insurance',
      user: insurancePrompt(snap, cost, this.config.style),
      schema: insuranceSchema(),
      context: { kind: 'insurance', cost, chips, cards },
      fallback: false,
      check: (p) => {
        const v = toBool(p.insurance);
        return v === null ? { ok: false, error: '"insurance" must be true or false' } : { ok: true, value: v, say: cleanSay(p.say) };
      },
    });
  }

  play(
    snap: TableSnapshot,
    handIndex: number,
    handCount: number,
    legal: Action[],
    cards: Card[],
    dealerUp: Card,
  ): Promise<Decision<Action>> {
    return this.ask<{ action?: unknown; say?: unknown }, Action>({
      kind: 'play',
      user: playPrompt(snap, handIndex, handCount, legal, this.config.style),
      schema: playSchema(legal),
      context: { kind: 'play', cards, dealerUp, legal },
      fallback: 'stand',
      check: (p) => {
        const a = typeof p.action === 'string' ? p.action.trim().toLowerCase() : '';
        if (legal.includes(a as Action)) return { ok: true, value: a as Action, say: cleanSay(p.say) };
        const shown = typeof p.action === 'string' ? `"${p.action}"` : 'that';
        return { ok: false, error: `${shown} is not legal here; legal: ${legal.join(', ')}` };
      },
    });
  }

  react(
    snap: TableSnapshot,
    summary: string,
    net: number,
    addressedBy?: { name: string; text: string },
  ): Promise<Decision<null>> {
    return this.ask<{ say?: unknown }, null>({
      kind: 'reaction',
      user: reactionPrompt(snap, summary, { addressedBy }),
      schema: reactionSchema(),
      context: { kind: 'reaction', net, addressed: !!addressedBy, dealer: this.config.role === 'dealer' },
      fallback: null,
      // A reaction can't be "wrong", only unparseable. Silence is not a blunder.
      check: (p) => ({ ok: true, value: null, say: cleanSay(p.say) }),
      silentFallback: true,
    });
  }

  /** Live table talk: a reply to a line, or spontaneous banter. Never a blunder. */
  chat(snap: TableSnapshot, mode: ChatMode, opts: { wildcard?: string; temperature?: number } = {}): Promise<Decision<null>> {
    return this.ask<{ say?: unknown }, null>({
      kind: 'reaction',
      user: chatPrompt(snap, mode, opts.wildcard),
      schema: reactionSchema(),
      context: {
        kind: 'reaction',
        net: 0,
        addressed: mode.type === 'reply' && mode.addressed,
        dealer: this.config.role === 'dealer',
        chat: mode.type,
        wild: !!opts.wildcard,
      },
      fallback: null,
      check: (p) => ({ ok: true, value: null, say: cleanSay(p.say) }),
      silentFallback: true,
      temperature: opts.temperature,
      retry: false,
    });
  }

  private async ask<P, V>(req: {
    kind: DecisionKind;
    user: string;
    schema: object;
    context: DecisionContext;
    fallback: V;
    check: (parsed: P) => Check<V>;
    silentFallback?: boolean;
    temperature?: number;
    /** Retry once on a bad answer (default true). Chat skips it: a dud line just means silence. */
    retry?: boolean;
  }): Promise<Decision<V>> {
    const timeoutMs = this.opts.timeoutMs ?? 30_000;
    let user = req.user;
    let totalMs = 0;
    let problem = '';
    let attempts = 0;

    for (let attempt = 1; attempt <= (req.retry === false ? 1 : 2); attempt++) {
      attempts = attempt;
      const res = await this.provider.decide<P>({
        model: this.config.model,
        system: this.system,
        user,
        schema: req.schema,
        timeoutMs,
        temperature: req.temperature ?? this.config.temperature,
        think: this.config.think,
        context: req.context,
      });
      totalMs += res.ms;

      let rejected: string | undefined;
      if (res.error) {
        problem = res.error;
      } else if (res.parsed === null || typeof res.parsed !== 'object') {
        problem = 'answer was not valid JSON';
        rejected = problem;
      } else {
        const result = req.check(res.parsed);
        if (result.ok) {
          this.log({ kind: req.kind, attempt, ms: res.ms, raw: res.raw });
          return { value: result.value, say: result.say, blunder: false, attempts: attempt, ms: totalMs, problem: attempt > 1 ? problem : undefined };
        }
        problem = result.error;
        rejected = result.error;
      }
      this.log({ kind: req.kind, attempt, ms: res.ms, raw: res.raw, error: res.error, rejected });

      // Timeouts and connection errors aren't retried: waiting twice makes the table crawl.
      if (res.error) break;
      user = `${req.user}\n\nYour previous answer was rejected: ${problem}. Answer again with valid JSON.`;
    }

    return { value: req.fallback, say: null, blunder: !req.silentFallback, problem, attempts, ms: totalMs };
  }

  private log(e: Omit<DebugEntry, 'at' | 'agent' | 'model'>): void {
    this.opts.debug?.({ at: new Date().toISOString(), agent: this.config.name, model: this.config.model, ...e });
  }
}

function toNumber(x: unknown): number | null {
  if (typeof x === 'number' && Number.isFinite(x)) return x;
  if (typeof x === 'string' && /^\s*\$?\d+(\.\d+)?\s*$/.test(x)) return Number(x.replace('$', ''));
  return null;
}

function toBool(x: unknown): boolean | null {
  if (typeof x === 'boolean') return x;
  if (typeof x === 'string') {
    const t = x.trim().toLowerCase();
    if (['true', 'yes', 'y'].includes(t)) return true;
    if (['false', 'no', 'n'].includes(t)) return false;
  }
  return null;
}
