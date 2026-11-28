// The table: runs rounds of the engine, asks agents (or the human) for each
// decision, handles table talk and reactions, and emits events for any front end
// (the terminal now, the WebSocket/browser in Milestone 3).

import { Shoe, cardToString, createRng, type Card, type Rng } from './engine/cards';
import { describeHand, handValue } from './engine/hand';
import { IllegalMoveError, Round, type RoundEvent, type SeatResult } from './engine/round';
import { type Action, type Rules, maxBetFor } from './engine/rules';
import { Agent, type DebugSink, type Decision, type DecisionKind } from './agents/agent';
import { type ChatLine, type ChatMode, type TableSnapshot, WILDCARDS } from './agents/prompts';
import type { LLMProvider } from './agents/provider';
import type { SeatsConfig } from './config';

export interface HumanController {
  bet(info: { chips: number; minBet: number; maxBet: number }): Promise<number>;
  insurance(info: { cost: number; chips: number }): Promise<boolean>;
  play(info: { handIndex: number; cards: Card[]; legal: Action[] }): Promise<Action>;
}

export interface TablePlayer {
  id: string;
  seatNo: number;
  name: string;
  isHuman: boolean;
  agent: Agent | null;
  chattiness: number;
  chips: number;
  /** Short result strings for the prompt ("won $50"), newest last. */
  history: string[];
  /** False once the seat has left the table. */
  seated: boolean;
}

export interface RoundSummary {
  seatId: string;
  name: string;
  net: number;
  chips: number;
  text: string;
  result: SeatResult;
}

export type TableEvent =
  | { type: 'roundStart'; handNumber: number; seatIds: string[] }
  | { type: 'engine'; event: RoundEvent }
  | { type: 'thinking'; seatId: string; kind: DecisionKind }
  | {
      type: 'decision';
      seatId: string;
      kind: DecisionKind;
      value: unknown;
      ms: number;
      blunder: boolean;
      attempts: number;
      problem?: string;
    }
  | { type: 'chat'; line: ChatLine; seatId?: string }
  /** Who is composing a line right now (chat or round reaction), in the order they started. */
  | { type: 'typing'; names: string[] }
  | { type: 'roundEnd'; handNumber: number; dealerCards: Card[]; summaries: RoundSummary[] }
  | { type: 'seatLeft'; seatId: string; name: string; chips: number }
  | { type: 'shuffle' };

export interface TableOptions {
  rules: Rules;
  seats: SeatsConfig;
  provider: LLMProvider;
  seed?: number;
  /** Per-decision model timeout. */
  timeoutMs?: number;
  /** Minimum time between actions, so the game is readable. 0 = as fast as possible. */
  minActionDelayMs?: number;
  /**
   * Pause before each step of the dealer's turn (hole card, each draw, the result) so
   * people can follow it. 0 = the whole turn lands at once.
   */
  dealerStepMs?: number;
  /** Required for the human seat to play; without it the human seat stays empty. */
  human?: HumanController;
  debug?: DebugSink;
  onEvent?: (e: TableEvent) => void;
  /** Live table talk between models. Leave out for the defaults; false = only answer when named by the human. */
  chat?: Partial<ChatSettings> | false;
}

export interface ChatSettings {
  /** Cap on chat calls per minute. The human's own messages always get answered. */
  perMinute: number;
  /** After this many quiet seconds someone may pipe up on their own. 0 = never. */
  idleSeconds: number;
  /** Chance that a model's line, not aimed at anyone, gets a reply from someone else. */
  followUp: number;
  /** Chance that a chat line is pushed somewhere unhinged. */
  unhinged: number;
  /** Sampling temperature for chat calls (decisions keep the seat's own). */
  temperature: number;
}

export const DEFAULT_CHAT: ChatSettings = { perMinute: 6, idleSeconds: 25, followUp: 0.35, unhinged: 0.15, temperature: 1.0 };
const CHAT_OFF: ChatSettings = { perMinute: 0, idleSeconds: 0, followUp: 0, unhinged: 0, temperature: 1.0 };
/** Model-to-model exchanges allowed after the last line that started a thread. */
const MAX_DEPTH = 3;

interface Talker {
  name: string;
  agent: Agent;
  seatId: string | null;
  weight: number;
}

interface ChatJob {
  talker: Talker;
  mode: ChatMode;
  depth: number;
  /** Answers to the human: never dropped, never budgeted. */
  priority: boolean;
}

const CHAT_KEEP = 50;

export class Table {
  readonly rules: Rules;
  readonly players: TablePlayer[];
  readonly dealer: Agent;
  readonly chat: ChatLine[] = [];
  readonly shoe: Shoe;
  handNumber = 0;
  /** The current round, or the last finished one (kept so its results stay on screen). */
  round: Round | null = null;
  private readonly rng: Rng;
  private readonly listeners: ((e: TableEvent) => void)[] = [];
  readonly chatSettings: ChatSettings;
  private readonly chatRng: Rng;
  private chatQueue: ChatJob[] = [];
  private chatBusy = false;
  private chatCalls: number[] = [];
  private lastLineAt = Date.now();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  /** Talk calls in flight per speaker. */
  private readonly typingCalls = new Map<string, number>();
  /** Engine events from the dealer's turn, held back so it can be shown step by step. */
  private held: RoundEvent[] | null = null;
  /** How much of the dealer's turn is on show while it plays out (null = all of it). */
  private dealerShow: { cards: number; hole: boolean; settled: boolean } | null = null;
  /** Set by stop(): no more decisions, reactions or chat. */
  private stopped = false;

  constructor(private readonly opts: TableOptions) {
    this.rules = opts.rules;
    const seed = opts.seed ?? Date.now() % 2 ** 31;
    this.rng = createRng(seed ^ 0x5eed);
    this.chatRng = createRng(seed ^ 0xc4a7);
    this.chatSettings = opts.chat === false ? CHAT_OFF : { ...DEFAULT_CHAT, ...opts.chat };
    this.shoe = Shoe.create({ decks: this.rules.decks, penetration: this.rules.penetration, rng: createRng(seed) });
    if (opts.onEvent) this.listeners.push(opts.onEvent);

    const agentOpts = { timeoutMs: opts.timeoutMs, debug: opts.debug };
    const d = opts.seats.dealer;
    this.dealer = new Agent({ ...d, role: 'dealer' }, opts.provider, agentOpts);

    this.players = opts.seats.seats
      .filter((s) => !s.human || opts.human)
      .map((s) => {
        const id = `seat${s.seat}`;
        if (s.human) {
          return { id, seatNo: s.seat, name: s.name ?? 'Newcomer', isHuman: true, agent: null, chattiness: 0, chips: this.rules.buyIn, history: [], seated: true };
        }
        const agent = new Agent({ ...s, role: 'player' }, opts.provider, agentOpts);
        return { id, seatNo: s.seat, name: s.name, isHuman: false, agent, chattiness: s.chattiness, chips: this.rules.buyIn, history: [], seated: true };
      });
  }

  on(listener: (e: TableEvent) => void): void {
    this.listeners.push(listener);
  }

  player(id: string): TablePlayer {
    const p = this.players.find((x) => x.id === id);
    if (!p) throw new Error(`No player ${id}`);
    return p;
  }

  get seatedPlayers(): TablePlayer[] {
    return this.players.filter((p) => p.seated);
  }

  /** Plays one full round. Returns null when nobody is left at the table. */
  async playRound(): Promise<RoundSummary[] | null> {
    const playing = this.seatedPlayers.filter((p) => maxBetFor(p.chips, this.rules) > 0);
    if (playing.length === 0) return null;

    this.handNumber++;
    this.held = null;
    this.dealerShow = null;
    const round = new Round(this.rules, this.shoe, playing.map((p) => ({ id: p.id, chips: p.chips })), (event) =>
      this.onEngine(event),
    );
    this.round = round;
    this.emit({ type: 'roundStart', handNumber: this.handNumber, seatIds: playing.map((p) => p.id) });
    const blunders: string[] = [];

    for (let pending = round.pending(); pending; pending = round.pending()) {
      if (this.stopped) return null;
      const p = this.player(pending.seatId);
      const seat = round.seat(p.id);
      const started = Date.now();
      this.emit({ type: 'thinking', seatId: p.id, kind: pending.type });

      if (pending.type === 'bet') {
        const d = p.agent
          ? await p.agent.bet(this.snapshot(round, p.id), seat.chips, pending.maxBet)
          : humanDecision(await this.opts.human!.bet({ chips: seat.chips, minBet: pending.minBet, maxBet: pending.maxBet }));
        this.report(p, 'bet', d, blunders);
        this.applyOr(p, 'bet', () => round.placeBet(p.id, d.value), () => round.placeBet(p.id, this.rules.minBet), blunders);
      } else if (pending.type === 'insurance') {
        const d = p.agent
          ? await p.agent.insurance(this.snapshot(round, p.id), pending.cost, seat.chips, seat.hands[0]!.cards)
          : humanDecision(await this.opts.human!.insurance({ cost: pending.cost, chips: seat.chips }));
        this.report(p, 'insurance', d, blunders);
        round.decideInsurance(p.id, d.value);
      } else {
        const hand = seat.hands[pending.handIndex]!;
        const d = p.agent
          ? await p.agent.play(
              this.snapshot(round, p.id),
              pending.handIndex,
              seat.hands.length,
              pending.legal,
              [...hand.cards],
              round.dealerUpcard!,
            )
          : humanDecision(await this.opts.human!.play({ handIndex: pending.handIndex, cards: [...hand.cards], legal: pending.legal }));
        this.report(p, 'play', d, blunders);
        this.applyOr(p, 'play', () => round.act(p.id, d.value), () => round.act(p.id, 'stand'), blunders);
      }
      await this.pace(started);
    }

    await this.playDealer();
    if (this.stopped) return null;

    // Settlement
    const results = round.results();
    const summaries: RoundSummary[] = results.map((r) => {
      const p = this.player(r.seatId);
      p.chips = r.chips;
      const text = summarizeSeat(r);
      p.history.push(text);
      if (p.history.length > 10) p.history.shift();
      return { seatId: p.id, name: p.name, net: r.net, chips: r.chips, text, result: r };
    });
    this.emit({ type: 'roundEnd', handNumber: this.handNumber, dealerCards: [...round.dealerCards], summaries });

    // Who's leaving (decided now so the dealer can mention it).
    const broke = summaries.filter((s) => maxBetFor(s.chips, this.rules) === 0).map((s) => this.player(s.seatId));

    if (!this.stopped) await this.reactions(round, summaries, blunders, broke);

    for (const p of broke) {
      p.seated = false;
      this.emit({ type: 'seatLeft', seatId: p.id, name: p.name, chips: p.chips });
    }
    if (this.shoe.reshuffleIfNeeded()) this.emit({ type: 'shuffle' });
    return summaries;
  }

  /** Stop for good (the game was abandoned): the current round ends at the next decision. */
  stop(): void {
    this.stopped = true;
    this.stopChatter();
  }

  /**
   * The round as the table sees it right now. While the dealer's turn is being played
   * out, cards not yet drawn and results not yet settled stay hidden.
   */
  view(): ReturnType<Round['view']> | undefined {
    const round = this.round;
    const v = round?.view();
    const show = this.dealerShow;
    if (!round || !v || !show) return v;
    const cards = v.dealer.cards.slice(0, show.cards).map((c, i) => (i === 1 && !show.hole ? null : c));
    const shown = cards.filter((c): c is Card => c !== null);
    return {
      ...v,
      dealer: { ...v.dealer, cards, total: show.hole ? handValueOf(shown) : null },
      seats: show.settled
        ? v.seats
        : v.seats.map((s) => {
            const seat = round.seat(s.id);
            const paid = seat.hands.reduce((a, h) => a + (h.payout ?? 0), 0) + seat.insurancePayout;
            return { ...s, chips: s.chips - paid, hands: s.hands.map((h) => ({ ...h, result: null })) };
          }),
    };
  }

  private onEngine(event: RoundEvent): void {
    if (this.held) {
      this.held.push(event);
      return;
    }
    // The hole card flips when the dealer's turn starts (or at a peeked blackjack):
    // from here on the engine finishes the round in one go, so hold it back and replay it.
    if (event.type === 'reveal' && (this.opts.dealerStepMs ?? 0) > 0) {
      this.held = [event];
      this.dealerShow = { cards: 2, hole: false, settled: false };
      return;
    }
    this.emit({ type: 'engine', event });
  }

  /** Replay the held dealer turn one step at a time. */
  private async playDealer(): Promise<void> {
    const held = this.held;
    const show = this.dealerShow;
    this.held = null;
    if (!held || !show) return;
    const step = this.opts.dealerStepMs ?? 0;
    const wait = (ms: number) => (this.stopped ? Promise.resolve() : new Promise((r) => setTimeout(r, ms)));
    for (const event of held) {
      if (event.type === 'reveal') {
        await wait(step);
        show.hole = true;
      } else if (event.type === 'dealerCard') {
        await wait(step);
        show.cards++;
      } else if (event.type === 'dealerDone') {
        await wait(step);
        show.settled = true;
      }
      this.emit({ type: 'engine', event });
    }
    this.dealerShow = null;
  }

  // -------------------------------------------------------------------------

  private async reactions(round: Round, summaries: RoundSummary[], blunders: string[], broke: TablePlayer[]): Promise<void> {
    const dealerCards = round.dealerCards;
    const roundText = [
      `Dealer had ${dealerCards.map(cardToString).join(' ')} (${describeHand(dealerCards)}).`,
      ...summaries.map((s) => `${s.name}: ${s.text}.`),
    ].join(' ');

    const notable: string[] = [];
    for (const s of summaries) {
      for (const h of s.result.hands) {
        if (h.result === 'blackjack') notable.push(`${s.name} got a blackjack`);
        if (h.doubled) notable.push(`${s.name} doubled to $${h.bet} and ${h.result === 'win' ? 'won' : h.result === 'push' ? 'pushed' : 'lost'}`);
      }
    }
    notable.push(...blunders);
    for (const p of broke) notable.push(`${p.name} is out of chips and leaving the table`);

    const calls: Promise<void>[] = [];
    for (const s of summaries) {
      const p = this.player(s.seatId);
      if (!p.agent || this.rng() >= p.chattiness) continue;
      calls.push(
        this.typingWhile(p.name, p.agent.react(this.snapshot(round, p.id), roundText, s.net)).then((d) => {
          this.report(p, 'reaction', d, []);
        }),
      );
    }
    const dealerTalks = notable.length > 0 ? this.rng() < Math.max(this.dealer.config.chattiness, 0.75) : this.rng() < this.dealer.config.chattiness;
    if (dealerTalks) {
      const text = notable.length ? `${roundText} Notable: ${notable.join('; ')}.` : roundText;
      calls.push(
        this.typingWhile(this.dealer.name, this.dealer.react(this.snapshot(round, null), text, 0)).then((d) => {
          if (d.say) this.say({ speaker: this.dealer.name, text: d.say, kind: 'dealer' });
        }),
      );
    }
    await Promise.all(calls);
  }

  /**
   * Apply a decision. The agent already validated it against the same rules, so the
   * engine rejecting it is a bug guard: apply the fallback and report a blunder.
   */
  private applyOr(p: TablePlayer, kind: DecisionKind, apply: () => void, fallback: () => void, blunders: string[]): void {
    try {
      apply();
    } catch (err) {
      if (!(err instanceof IllegalMoveError)) throw err;
      fallback();
      const fb = kind === 'bet' ? this.rules.minBet : 'stand';
      this.emit({ type: 'decision', seatId: p.id, kind, value: fb, ms: 0, blunder: true, attempts: 0, problem: err.message });
      blunders.push(`${p.name} fumbled a ${kind} decision (${err.message})`);
    }
  }

  private report(p: TablePlayer, kind: DecisionKind, d: Decision<unknown>, blunders: string[]): void {
    if (kind !== 'reaction') {
      this.emit({
        type: 'decision',
        seatId: p.id,
        kind,
        value: d.value,
        ms: d.ms,
        blunder: d.blunder,
        attempts: d.attempts,
        problem: d.problem,
      });
    }
    if (d.blunder) blunders.push(`${p.name} fumbled a ${kind} decision (${d.problem ?? 'invalid answer'})`);
    if (d.say) this.say({ speaker: p.name, text: d.say, kind: p.isHuman ? 'human' : 'player' }, p.id);
  }

  /** The human speaks at the table. Someone answers: whoever they named, or whoever feels like it. */
  humanSay(text: string): void {
    const human = this.players.find((p) => p.isHuman);
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!human || !clean) return;
    this.say({ speaker: human.name, text: clean, kind: 'human' }, human.id);
  }

  // -------------------------------------------------------------------------
  // Live chat. Every line can draw a reply; quiet stretches draw banter. Calls run
  // one at a time, unprompted ones within a per-minute budget, so the table never
  // floods the models.

  /** Start the idle-banter timer (the session does this; the terminal table doesn't need it). */
  startChatter(): void {
    if (this.idleTimer || this.chatSettings.idleSeconds <= 0) return;
    this.lastLineAt = Date.now();
    this.idleTimer = setInterval(() => this.idleTick(), 2_000);
    this.idleTimer.unref?.();
  }

  stopChatter(): void {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
    this.chatQueue = [];
  }

  /** Names of everyone composing a line right now. */
  get typing(): string[] {
    return [...this.typingCalls.keys()];
  }

  /** Mark `name` as typing until `call` settles. */
  private async typingWhile<T>(name: string, call: Promise<T>): Promise<T> {
    this.typingCalls.set(name, (this.typingCalls.get(name) ?? 0) + 1);
    this.emit({ type: 'typing', names: this.typing });
    try {
      return await call;
    } finally {
      const n = (this.typingCalls.get(name) ?? 1) - 1;
      if (n > 0) this.typingCalls.set(name, n);
      else this.typingCalls.delete(name);
      this.emit({ type: 'typing', names: this.typing });
    }
  }

  /** True while a chat call is in flight or queued. */
  get chatting(): boolean {
    return this.chatBusy || this.chatQueue.length > 0;
  }

  private talkers(): Talker[] {
    const out: Talker[] = this.players
      .filter((p) => p.agent && p.seated)
      .map((p) => ({ name: p.name, agent: p.agent!, seatId: p.id, weight: 0.05 + p.chattiness }));
    out.push({ name: this.dealer.name, agent: this.dealer, seatId: null, weight: 0.05 + this.dealer.config.chattiness * 0.6 });
    return out;
  }

  private pickTalker(from: Talker[]): Talker | null {
    const total = from.reduce((a, t) => a + t.weight, 0);
    let r = this.chatRng() * total;
    for (const t of from) if ((r -= t.weight) < 0) return t;
    return from.at(-1) ?? null;
  }

  /** Someone said something: decide who, if anyone, answers. */
  private heard(line: ChatLine, depth: number): void {
    if (line.kind === 'system') return;
    this.lastLineAt = Date.now();
    const s = this.chatSettings;
    const fromHuman = line.kind === 'human';
    const others = this.talkers().filter((t) => t.name !== line.speaker);
    const from = { name: line.speaker, text: line.text };
    const named = others.filter((t) => mentions(line.text, t.name));

    if (named.length) {
      for (const t of named) {
        if (fromHuman) this.queueChat({ talker: t, mode: { type: 'reply', from, addressed: true }, depth: 1, priority: true });
        else if (depth <= MAX_DEPTH && this.chatRng() < 0.75) {
          this.queueChat({ talker: t, mode: { type: 'reply', from, addressed: true }, depth: depth + 1, priority: false });
        }
      }
      return;
    }
    // Unaddressed: someone always answers the human; model lines only sometimes, and threads die out.
    if (s === CHAT_OFF) return;
    if (!fromHuman && (depth > MAX_DEPTH || this.chatRng() >= s.followUp)) return;
    const t = this.pickTalker(others);
    if (t) this.queueChat({ talker: t, mode: { type: 'reply', from, addressed: false }, depth: depth + 1, priority: fromHuman });
  }

  private idleTick(): void {
    const s = this.chatSettings;
    if (this.chatting || s.idleSeconds <= 0) return;
    const quietMs = Date.now() - this.lastLineAt;
    // A bit of jitter so it doesn't feel like a metronome.
    if (quietMs < s.idleSeconds * 1000 * (0.7 + 0.6 * this.chatRng())) return;
    this.lastLineAt = Date.now(); // whether or not anyone talks, wait another stretch
    const t = this.pickTalker(this.talkers());
    if (t) this.queueChat({ talker: t, mode: { type: 'banter' }, depth: 1, priority: false });
  }

  private underBudget(): boolean {
    const now = Date.now();
    this.chatCalls = this.chatCalls.filter((t) => now - t < 60_000);
    return this.chatCalls.length < this.chatSettings.perMinute;
  }

  private queueChat(job: ChatJob): void {
    if (this.stopped) return;
    if (job.priority) {
      if (this.chatQueue.filter((j) => j.priority).length >= 3) return;
      // Answers to the human jump ahead of model-to-model chatter.
      const at = this.chatQueue.findIndex((j) => !j.priority);
      this.chatQueue.splice(at < 0 ? this.chatQueue.length : at, 0, job);
    } else {
      // One unprompted line waiting at most: no backlog of stale replies.
      if (this.chatQueue.some((j) => !j.priority) || !this.underBudget()) return;
      this.chatQueue.push(job);
    }
    void this.pumpChat();
  }

  private async pumpChat(): Promise<void> {
    if (this.chatBusy) return;
    this.chatBusy = true;
    try {
      for (let job = this.chatQueue.shift(); job; job = this.chatQueue.shift()) {
        const { talker } = job;
        if (talker.seatId && !this.player(talker.seatId).seated) continue;
        this.chatCalls.push(Date.now());
        const s = this.chatSettings;
        const wildcard = s.unhinged > 0 && this.chatRng() < s.unhinged ? WILDCARDS[Math.floor(this.chatRng() * WILDCARDS.length)] : undefined;
        const d = await this.typingWhile(
          talker.name,
          talker.agent.chat(this.snapshot(this.round, talker.seatId), job.mode, { wildcard, temperature: s.temperature }),
        );
        if (d.say) this.say({ speaker: talker.name, text: d.say, kind: talker.seatId ? 'player' : 'dealer' }, talker.seatId ?? undefined, job.depth);
      }
    } finally {
      this.chatBusy = false;
    }
  }

  private say(line: ChatLine, seatId?: string, depth = 0): void {
    this.chat.push(line);
    if (this.chat.length > CHAT_KEEP) this.chat.shift();
    this.emit({ type: 'chat', line, seatId });
    this.heard(line, depth);
  }

  private async pace(started: number): Promise<void> {
    const wait = (this.opts.minActionDelayMs ?? 0) - (Date.now() - started);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  private emit(e: TableEvent): void {
    for (const l of this.listeners) l(e);
  }

  /** What `selfId` can see right now (null = the dealer's view: same public info). */
  snapshot(round: Round | null, selfId: string | null): TableSnapshot {
    const view = round && round === this.round ? this.view() : round?.view();
    const inRound = new Set(view?.seats.map((s) => s.id) ?? []);
    return {
      rules: this.rules,
      handNumber: this.handNumber,
      shoe: { remaining: this.shoe.remaining, total: this.shoe.total },
      dealerName: this.dealer.name,
      dealerCards: view?.dealer.cards ?? [],
      seats: this.players
        .filter((p) => p.seated && (inRound.size === 0 || inRound.has(p.id)))
        .map((p) => {
          const vs = view?.seats.find((s) => s.id === p.id);
          return {
            seatNo: p.seatNo,
            name: p.name,
            isSelf: p.id === selfId,
            isHuman: p.isHuman,
            chips: vs?.chips ?? p.chips,
            bet: vs?.baseBet ?? 0,
            insurance: vs?.insurance ?? 0,
            hands: (vs?.hands ?? []).map((h) => ({
              cards: h.cards,
              bet: h.bet,
              doubled: h.doubled,
              surrendered: h.surrendered,
              fromSplit: h.fromSplit,
            })),
          };
        }),
      chat: this.chat.slice(-10),
      myRecentResults: selfId ? this.player(selfId).history : [],
    };
  }
}

function mentions(text: string, name: string): boolean {
  return new RegExp(`(^|[^\\p{L}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'iu').test(text);
}

function handValueOf(cards: Card[]): number {
  return handValue(cards).total;
}

function humanDecision<V>(value: V): Decision<V> {
  return { value, say: null, blunder: false, attempts: 1, ms: 0 };
}

const money = (n: number) => `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** "won $50 (blackjack)", "lost $100 (bust)", "split 2 hands: won, lost; even". */
export function summarizeSeat(r: SeatResult): string {
  const net = r.net === 0 ? 'even' : r.net > 0 ? `won ${money(r.net)}` : `lost ${money(r.net)}`;
  const label = (res: string) =>
    ({ blackjack: 'blackjack', win: 'won', push: 'push', lose: 'lost', bust: 'bust', surrender: 'surrendered' })[res] ?? res;
  const ins = r.insuranceCost > 0 ? (r.insurancePayout > 0 ? ', insurance paid' : ', insurance lost') : '';
  if (r.hands.length === 1) {
    const h = r.hands[0]!;
    const how = h.result === 'win' || h.result === 'lose' || h.result === 'push' ? '' : ` (${label(h.result)})`;
    const dbl = h.doubled ? ' on a double' : '';
    return `${net}${how}${dbl}${ins}`;
  }
  return `split ${r.hands.length} hands: ${r.hands.map((h) => label(h.result)).join(', ')}; ${net}${ins}`;
}
