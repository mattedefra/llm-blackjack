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
  rules: { minBet: number; maxBet: number; increment: number; buyIn: number; blackjackPays: string; dealerHitsSoft17: boolean };
  backend: { name: string; ok: boolean; problem?: string; hint?: string };
}

/** Moments the UI animates (bubbles come from `chat`). */
export type GameEvent =
  | { type: 'chat'; entry: ChatEntry }
  | { type: 'decision'; seatId: string; kind: 'bet' | 'insurance' | 'play'; value: unknown; blunder: boolean }
  | { type: 'reveal' }
  | { type: 'dealerDone'; total: number; bust: boolean; blackjack: boolean }
  | { type: 'roundEnd'; nets: { seatId: string; net: number }[] }
  | { type: 'shuffle' }
  | { type: 'seatLeft'; seatId: string; name: string };

export type ServerMessage = { type: 'state'; state: GameState } | { type: 'event'; event: GameEvent };

export type ClientMessage =
  | { type: 'start' }
  | { type: 'deal'; bet: number }
  | { type: 'insurance'; take: boolean }
  | { type: 'action'; action: Action }
  | { type: 'say'; text: string }
  | { type: 'cashout' }
  | { type: 'newGame' };
