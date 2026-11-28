// Messages between the game server and the browser. Types only: the web app imports these.

import type { Card } from './engine/cards';
import type { HandResult } from './engine/settle';
import type { Action } from './engine/rules';
import type { ChatLine } from './agents/prompts';

export type { Card, HandResult, Action };

export interface HandView {
  cards: Card[];
  total: number;
  soft: boolean;
  bet: number;
  doubled: boolean;
  surrendered: boolean;
  result: HandResult | null;
}

export interface SeatView {
  id: string;
  seatNo: number;
  name: string;
  /** Portrait id (e.g. "vince"); null for the human or a character without art. */
  character: string | null;
  model: string | null;
  persona: string | null;
  isHuman: boolean;
  seated: boolean;
  /** Playing in the current/last round. */
  inRound: boolean;
  chips: number;
  bet: number;
  insurance: number;
  hands: HandView[];
  /** Index of the hand being played right now, if it's this seat's turn. */
  activeHand: number | null;
  thinking: boolean;
  /** Net result of this seat's last finished round. */
  lastNet: number | null;
}

export type Prompt =
  | { type: 'bet'; min: number; max: number; increment: number; chips: number; lastBet: number }
  | { type: 'insurance'; cost: number }
  | { type: 'play'; handIndex: number; legal: Action[] };

export interface ChatEntry extends ChatLine {
  id: number;
  seatId?: string;
}

export interface GameState {
  status: 'lobby' | 'betting' | 'playing' | 'ended';
  endedReason?: 'cashout' | 'broke';
  handNumber: number;
  shoe: { remaining: number; total: number };
  dealer: {
    name: string;
    character: string | null;
    model: string;
    persona: string;
    /** null = face down */
    cards: (Card | null)[];
    total: number | null;
    thinking: boolean;
  };
  seats: SeatView[];
  humanSeatId: string | null;
  prompt: Prompt | null;
  chat: ChatEntry[];
  /** Names of the players/dealer composing a chat line right now. */
  typing: string[];
  rules: { minBet: number; maxBet: number; increment: number; buyIn: number; blackjackPays: string; dealerHitsSoft17: boolean };
  backend: { name: string; ok: boolean; problem?: string; hint?: string };
  /** Model setup, sent in the lobby only. */
  setup?: SetupView;
}

export interface SetupView {
  /** The server was found by probing (no LLM_BACKEND / LLM_URL). */
  auto: boolean;
  /** Auto mode found no server; mock bots are playing. */
  fallback: boolean;
  /** Base URL of the server in use. */
  url: string | null;
  /** Every server the probe found. */
  servers: { label: string; url: string; models: number }[];
  /** Chat models on the server in use, best first. */
  models: string[];
  /** Seat numbers (0 = dealer) whose model was picked automatically because the configured one is missing. */
  picked: number[];
  /** LLM_MODEL is set, so picks in the lobby are overridden by it. */
  envModel: string | null;
  /** config/seats.local.json exists. */
  saved: boolean;
}

export interface ModelTestView {
  seatNo: number;
  model: string;
  ok: boolean;
  ms: number;
  slow: boolean;
  detail: string;
}

/** Moments the UI animates (bubbles come from `chat`). */
export type GameEvent =
  | { type: 'chat'; entry: ChatEntry }
  | { type: 'decision'; seatId: string; kind: 'bet' | 'insurance' | 'play'; value: unknown; blunder: boolean }
  | { type: 'reveal' }
  | { type: 'dealerDone'; total: number; bust: boolean; blackjack: boolean }
  | { type: 'roundEnd'; nets: { seatId: string; net: number }[] }
  | { type: 'shuffle' }
  | { type: 'seatLeft'; seatId: string; name: string }
  | { type: 'modelTest'; result: ModelTestView | { seatNo: number; model: string; pending: true } }
  | { type: 'saved'; path: string };

export type ServerMessage = { type: 'state'; state: GameState } | { type: 'event'; event: GameEvent };

export type ClientMessage =
  | { type: 'start' }
  | { type: 'deal'; bet: number }
  | { type: 'insurance'; take: boolean }
  | { type: 'action'; action: Action }
  | { type: 'say'; text: string }
  | { type: 'cashout' }
  | { type: 'newGame' }
  /** Lobby: seat a model (seatNo 0 = dealer). */
  | { type: 'setModel'; seatNo: number; model: string }
  /** Lobby: one test decision with this seat's model. */
  | { type: 'testModel'; seatNo: number }
  /** Lobby: write the current models to config/seats.local.json. */
  | { type: 'saveSeats' }
  /** Lobby: probe for servers again. */
  | { type: 'rescan' }
  /** Lobby: switch to another server the probe found. */
  | { type: 'useServer'; url: string };
