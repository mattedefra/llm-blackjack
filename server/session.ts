// One game for the human in the browser: wraps a Table, turns browser messages into
// the human seat's decisions, and publishes a public GameState after every change.
// The hole card only leaves the server once the engine has revealed it.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { handValue } from './engine/hand';
import { type Action, type Rules, maxBetFor, validateBet } from './engine/rules';
import type { DebugSink } from './agents/agent';
import type { LLMProvider } from './agents/provider';
import { PROJECT_ROOT, configuredModels, type SeatsConfig } from './config';
import type { ChatEntry, ClientMessage, GameEvent, GameState, Prompt, SeatView } from './protocol';
import { Table, type HumanController, type TableEvent } from './table';

const ART_DIR = join(PROJECT_ROOT, 'web', 'public', 'art', 'characters');

export function portraitFor(name: string, explicit?: string): string | null {
  const id = (explicit ?? name).toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return existsSync(join(ART_DIR, `${id}_neutral.png`)) ? id : null;
}

export interface SessionOptions {
  rules: Rules;
  seats: SeatsConfig;
  provider: LLMProvider;
  seed?: number;
  timeoutMs?: number;
  /** Minimum time between actions so people can follow the game. */
  actionDelayMs?: number;
  /** Pause before each step of the dealer's turn. */
  dealerStepMs?: number;
  debug?: DebugSink;
}

type Listener = (msg: { type: 'state'; state: GameState } | { type: 'event'; event: GameEvent }) => void;

export class GameSession {
  status: GameState['status'] = 'betting';
  endedReason: GameState['endedReason'];
  readonly table: Table;
  private prompt: Prompt | null = null;
  private listeners = new Set<Listener>();
  private chat: ChatEntry[] = [];
  private chatId = 0;
  private thinking: string | null = null;
  private lastNet = new Map<string, number>();
  private lastBet: number;
  private pendingBet = 0;
  private waitDeal: ((v: number | 'cashout') => void) | null = null;
  private waitInsurance: ((v: boolean) => void) | null = null;
  private waitAction: ((v: Action) => void) | null = null;
  private backend: GameState['backend'];
  private readonly humanId: string | null;
  private stopped = false;

  constructor(private readonly opts: SessionOptions, backend: GameState['backend']) {
    this.backend = backend;
    this.lastBet = opts.rules.minBet * 2;
    const human: HumanController = {
      bet: async ({ minBet, maxBet }) => Math.min(Math.max(this.pendingBet, minBet), maxBet),
      insurance: ({ cost }) =>
        new Promise<boolean>((resolve) => {
          this.prompt = { type: 'insurance', cost };
          this.waitInsurance = resolve;
          this.publish();
        }),
      play: ({ handIndex, legal }) =>
        new Promise<Action>((resolve) => {
          this.prompt = { type: 'play', handIndex, legal };
          this.waitAction = resolve;
          this.publish();
        }),
    };
    this.table = new Table({
      rules: opts.rules,
      seats: opts.seats,
      provider: opts.provider,
      seed: opts.seed,
      timeoutMs: opts.timeoutMs,
      minActionDelayMs: opts.actionDelayMs ?? 1000,
      dealerStepMs: opts.dealerStepMs ?? 900,
      human,
      debug: opts.debug,
      chat: opts.seats.chat,
      onEvent: (e) => this.onTableEvent(e),
    });
    this.humanId = this.table.players.find((p) => p.isHuman)?.id ?? null;
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    l({ type: 'state', state: this.state() });
    return () => this.listeners.delete(l);
  }

  /** Runs rounds until the human cashes out or goes broke. */
  async run(): Promise<void> {
    this.table.startChatter();
    for (;;) {
      if (this.stopped) return;
      const human = this.humanId ? this.table.player(this.humanId) : null;
      if (!human || !human.seated || maxBetFor(human.chips, this.opts.rules) === 0) return this.end('broke');

      this.status = 'betting';
      const max = maxBetFor(human.chips, this.opts.rules);
      this.prompt = {
        type: 'bet',
        min: this.opts.rules.minBet,
        max,
        increment: this.opts.rules.betIncrement,
        chips: human.chips,
        lastBet: Math.min(this.lastBet, max),
      };
      this.publish();
      const choice = await new Promise<number | 'cashout'>((resolve) => (this.waitDeal = resolve));
      this.waitDeal = null;
      if (choice === 'cashout') return this.end('cashout');

      this.pendingBet = choice;
      this.lastBet = choice;
      this.status = 'playing';
      this.prompt = null;
      this.publish();
      try {
        await this.table.playRound();
      } catch (err) {
        this.system(`Something went wrong this round: ${(err as Error).message}`);
      }
      this.prompt = null;
      this.thinking = null;
      this.publish();
    }
  }

  handle(msg: ClientMessage): string | null {
    switch (msg.type) {
      case 'deal': {
        if (!this.waitDeal || this.prompt?.type !== 'bet') return 'Not betting right now';
        const human = this.table.player(this.humanId!);
        const err = validateBet(msg.bet, human.chips, this.opts.rules);
        if (err) return err;
        this.waitDeal(msg.bet);
        return null;
      }
      case 'cashout':
        if (!this.waitDeal) return 'You can cash out between hands';
        this.waitDeal('cashout');
        return null;
      case 'insurance':
        if (!this.waitInsurance) return 'No insurance decision pending';
        this.resolve(this.waitInsurance, msg.take);
        return null;
      case 'action': {
        if (!this.waitAction || this.prompt?.type !== 'play') return 'Not your turn';
        if (!this.prompt.legal.includes(msg.action)) return `${msg.action} is not legal here`;
        this.resolve(this.waitAction, msg.action);
        return null;
      }
      case 'say':
        this.table.humanSay(String(msg.text ?? ''));
        return null;
      default:
        return null;
    }
  }

  /**
   * Abandon the game (New Game, or a fresh start): no more model calls, chat or rounds.
   * Whatever was waiting on the human is released so run() can return.
   */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.table.stop();
    this.listeners.clear();
    const { waitDeal, waitInsurance, waitAction } = this;
    this.waitDeal = null;
    this.resolve(null, null);
    waitDeal?.('cashout');
    waitInsurance?.(false);
    waitAction?.('stand');
  }

  /** Clear the prompt, then hand the answer to whoever is waiting for it. */
  private resolve<V>(resolver: ((v: V) => void) | null, value: V): void {
    this.waitInsurance = null;
    this.waitAction = null;
    this.prompt = null;
    resolver?.(value);
  }

  private end(reason: 'cashout' | 'broke'): void {
    this.table.stopChatter();
    this.status = 'ended';
    this.endedReason = reason;
    this.prompt = null;
    this.publish();
  }

  private system(text: string): void {
    const entry: ChatEntry = { id: ++this.chatId, speaker: 'Table', text, kind: 'system' };
    this.chat.push(entry);
    this.emit({ type: 'chat', entry });
  }

  private onTableEvent(e: TableEvent): void {
    switch (e.type) {
      case 'thinking':
        this.thinking = e.seatId;
        break;
      case 'decision':
        if (this.thinking === e.seatId) this.thinking = null;
        if (e.kind !== 'reaction') this.emit({ type: 'decision', seatId: e.seatId, kind: e.kind, value: e.value, blunder: e.blunder });
        break;
      case 'chat': {
        const entry: ChatEntry = { ...e.line, id: ++this.chatId, seatId: e.seatId };
        this.chat.push(entry);
        if (this.chat.length > 80) this.chat.shift();
        this.emit({ type: 'chat', entry });
        break;
      }
      case 'roundEnd':
        for (const s of e.summaries) this.lastNet.set(s.seatId, s.net);
        this.emit({ type: 'roundEnd', nets: e.summaries.map((s) => ({ seatId: s.seatId, net: s.net })) });
        break;
      case 'roundStart':
        for (const id of e.seatIds) this.lastNet.delete(id);
        break;
      case 'engine':
        if (e.event.type === 'reveal') this.emit({ type: 'reveal' });
        if (e.event.type === 'dealerDone') this.emit({ type: 'dealerDone', total: e.event.total, bust: e.event.bust, blackjack: e.event.blackjack });
        break;
      case 'shuffle':
        this.system('The cut card came out. Fresh shoe!');
        this.emit({ type: 'shuffle' });
        break;
      case 'seatLeft':
        this.system(`${e.name} is out of chips and leaves the table.`);
        this.emit({ type: 'seatLeft', seatId: e.seatId, name: e.name });
        break;
    }
    this.publish();
  }

  private emit(event: GameEvent): void {
    for (const l of this.listeners) l({ type: 'event', event });
  }

  private publish(): void {
    const state = this.state();
    for (const l of this.listeners) l({ type: 'state', state });
  }

  state(): GameState {
    const t = this.table;
    const round = t.round;
    const view = t.view();
    const pending = round?.pending();
    const cfg = this.opts.seats;
    const seatCfg = new Map(cfg.seats.map((s) => [`seat${s.seat}`, s]));

    const seats: SeatView[] = t.players.map((p) => {
      const vs = view?.seats.find((s) => s.id === p.id);
      const sc = seatCfg.get(p.id);
      return {
        id: p.id,
        seatNo: p.seatNo,
        name: p.name,
        character: p.isHuman ? null : portraitFor(p.name, sc && !sc.human ? sc.character : undefined),
        model: p.agent?.config.model ?? null,
        persona: p.agent?.config.persona ?? null,
        isHuman: p.isHuman,
        seated: p.seated,
        inRound: !!vs,
        chips: vs ? vs.chips : p.chips,
        bet: vs?.baseBet ?? 0,
        insurance: vs?.insurance ?? 0,
        hands: (vs?.hands ?? []).map((h) => ({
          cards: h.cards,
          total: handValue(h.cards).total,
          soft: handValue(h.cards).soft,
          bet: h.bet,
          doubled: h.doubled,
          surrendered: h.surrendered,
          result: h.result,
        })),
        activeHand: pending?.type === 'play' && pending.seatId === p.id ? pending.handIndex : null,
        thinking: this.thinking === p.id && !p.isHuman,
        lastNet: this.lastNet.get(p.id) ?? null,
      };
    });

    const r = this.opts.rules;
    return {
      status: this.status,
      endedReason: this.endedReason,
      handNumber: t.handNumber,
      shoe: { remaining: t.shoe.remaining, total: t.shoe.total },
      dealer: {
        name: t.dealer.name,
        character: portraitFor(t.dealer.name, cfg.dealer.character),
        model: t.dealer.config.model,
        persona: t.dealer.config.persona,
        cards: view?.dealer.cards ?? [],
        total: view?.dealer.total ?? null,
        thinking: false,
      },
      seats,
      humanSeatId: this.humanId,
      prompt: this.prompt,
      chat: this.chat.slice(-60),
      typing: t.typing,
      rules: {
        minBet: r.minBet,
        maxBet: r.maxBet,
        increment: r.betIncrement,
        buyIn: r.buyIn,
        blackjackPays: r.blackjackPayout === 1.5 ? '3 to 2' : r.blackjackPayout === 1.2 ? '6 to 5' : `${r.blackjackPayout} to 1`,
        dealerHitsSoft17: r.dealerHitsSoft17,
      },
      backend: this.backend,
    };
  }
}

/** Lobby state before a game starts (shows the cast and whether the model server is up). */
export function lobbyState(opts: SessionOptions, backend: GameState['backend']): GameState {
  const s = new GameSession(opts, backend).state();
  return { ...s, status: 'lobby', handNumber: 0 };
}

/** Is every model the seats need available on the backend? */
export async function checkBackend(provider: LLMProvider, seats: SeatsConfig, hint: string): Promise<GameState['backend']> {
  try {
    const available = await provider.listModels();
    const missing = configuredModels(seats).filter((m) => !available.includes(m) && !available.includes(`${m}:latest`));
    if (missing.length) return { name: provider.name, ok: false, problem: `Missing models: ${missing.join(', ')}`, hint: `${hint} Or set LLM_MODEL to a model the server has (see SETUP.md).`.trim() };
    return { name: provider.name, ok: true };
  } catch (err) {
    return { name: provider.name, ok: false, problem: `Can't reach the ${provider.name} server (${(err as Error).message})`, hint };
  }
}
