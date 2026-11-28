// One round of blackjack as a state machine.
//
// The round only advances when it gets the decision it is waiting for. Call `pending()`
// to see who must decide what, then `placeBet`, `decideInsurance` or `act`. Everything
// in between (dealing, peeking, dealer play, settlement) happens automatically.
//
// Pure: no I/O, no timers, no randomness other than what the shoe deals.

import { type Card, Shoe, isTenValue } from './cards';
import { handValue, isBlackjack, isPair } from './hand';
import { type Action, type HandState, type Rules, legalActions, maxBetFor, validateBet } from './rules';
import { type HandResult, dealerShouldHit, settleHand, settleInsurance } from './settle';

export type Phase = 'betting' | 'dealing' | 'insurance' | 'playing' | 'dealer' | 'complete';

export interface SeatInput {
  id: string;
  chips: number;
}

export interface PlayerHand extends HandState {
  result?: HandResult;
  payout?: number;
}

export interface Seat {
  id: string;
  /** Chips not currently on the table. */
  chips: number;
  startingChips: number;
  baseBet: number;
  hands: PlayerHand[];
  insuranceCost: number;
  insurancePayout: number;
}

export type PendingDecision =
  | { type: 'bet'; seatId: string; minBet: number; maxBet: number }
  | { type: 'insurance'; seatId: string; cost: number }
  | { type: 'play'; seatId: string; handIndex: number; legal: Action[] };

/**
 * Events are safe to broadcast: the hole card is dealt as `card: null` and only
 * appears in the `reveal` event.
 */
export type RoundEvent =
  | { type: 'bet'; seatId: string; amount: number }
  | { type: 'playerCard'; seatId: string; handIndex: number; card: Card }
  | { type: 'dealerCard'; card: Card | null }
  | { type: 'insurance'; seatId: string; taken: boolean; cost: number }
  | { type: 'peek'; dealerBlackjack: boolean }
  | { type: 'action'; seatId: string; handIndex: number; action: Action }
  | { type: 'split'; seatId: string; handIndex: number }
  | { type: 'reveal'; card: Card }
  | { type: 'dealerDone'; total: number; bust: boolean; blackjack: boolean }
  | { type: 'handSettled'; seatId: string; handIndex: number; result: HandResult; bet: number; payout: number }
  | { type: 'insuranceSettled'; seatId: string; cost: number; payout: number }
  | { type: 'roundComplete' };

export class IllegalMoveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IllegalMoveError';
  }
}

export interface SeatResult {
  seatId: string;
  startingChips: number;
  chips: number;
  /** chips - startingChips */
  net: number;
  initialBet: number;
  /** All money put on hands, including doubles and splits (not insurance). */
  totalWagered: number;
  insuranceCost: number;
  insurancePayout: number;
  hands: { cards: Card[]; bet: number; result: HandResult; payout: number; doubled: boolean; fromSplit: boolean }[];
}

export class Round {
  readonly seats: Seat[];
  readonly dealerCards: Card[] = [];
  readonly events: RoundEvent[] = [];
  phase: Phase = 'betting';
  holeRevealed = false;
  /** Set once the dealer's blackjack status is known (at peek, or at reveal). */
  dealerBlackjack: boolean | null = null;

  private turn = 0;
  private handIdx = 0;

  constructor(
    readonly rules: Rules,
    private readonly shoe: Shoe,
    seats: SeatInput[],
    private readonly onEvent?: (e: RoundEvent) => void,
  ) {
    if (seats.length === 0) throw new Error('A round needs at least one seat');
    const ids = new Set<string>();
    this.seats = seats.map((s) => {
      if (ids.has(s.id)) throw new Error(`Duplicate seat id ${s.id}`);
      ids.add(s.id);
      if (maxBetFor(s.chips, rules) === 0) throw new Error(`Seat ${s.id} can't cover the table minimum`);
      return { id: s.id, chips: s.chips, startingChips: s.chips, baseBet: 0, hands: [], insuranceCost: 0, insurancePayout: 0 };
    });
  }

  // -------------------------------------------------------------------------
  // Queries

  get dealerUpcard(): Card | undefined {
    return this.dealerCards[0];
  }

  /** What the round is waiting for, or null when it's complete. */
  pending(): PendingDecision | null {
    // Event listeners can call this mid-transition (e.g. while the cards are being dealt
    // after the last bet), when `turn` already points past the last seat.
    const seat = this.seats[this.turn];
    if (!seat) return null;
    switch (this.phase) {
      case 'betting':
        return { type: 'bet', seatId: seat.id, minBet: this.rules.minBet, maxBet: maxBetFor(seat.chips, this.rules) };
      case 'insurance':
        return { type: 'insurance', seatId: seat.id, cost: seat.baseBet / 2 };
      case 'playing': {
        if (!seat.hands[this.handIdx]) return null;
        return { type: 'play', seatId: seat.id, handIndex: this.handIdx, legal: this.legalFor(seat, this.handIdx) };
      }
      default:
        return null;
    }
  }

  seat(id: string): Seat {
    const s = this.seats.find((x) => x.id === id);
    if (!s) throw new Error(`No seat ${id}`);
    return s;
  }

  /**
   * What anyone at the table can see. The hole card is null until revealed.
   * This is the only view that should ever be handed to an agent.
   */
  view() {
    return {
      phase: this.phase,
      dealer: {
        cards: this.dealerCards.map((c, i) => (i === 1 && !this.holeRevealed ? null : c)),
        upcard: this.dealerUpcard ?? null,
        total: this.holeRevealed ? handValue(this.dealerCards).total : null,
      },
      seats: this.seats.map((s) => ({
        id: s.id,
        chips: s.chips,
        baseBet: s.baseBet,
        insurance: s.insuranceCost,
        hands: s.hands.map((h) => ({
          cards: [...h.cards],
          bet: h.bet,
          ...handValue(h.cards),
          doubled: h.doubled,
          surrendered: h.surrendered,
          fromSplit: h.fromSplit,
          done: h.done,
          result: h.result ?? null,
        })),
      })),
      shoe: { remaining: this.shoe.remaining, total: this.shoe.total },
      pending: this.pending(),
    };
  }

  results(): SeatResult[] {
    if (this.phase !== 'complete') throw new Error('Round is not complete');
    return this.seats.map((s) => ({
      seatId: s.id,
      startingChips: s.startingChips,
      chips: s.chips,
      net: s.chips - s.startingChips,
      initialBet: s.baseBet,
      totalWagered: s.hands.reduce((sum, h) => sum + h.bet, 0),
      insuranceCost: s.insuranceCost,
      insurancePayout: s.insurancePayout,
      hands: s.hands.map((h) => ({
        cards: [...h.cards],
        bet: h.bet,
        result: h.result!,
        payout: h.payout!,
        doubled: h.doubled,
        fromSplit: h.fromSplit,
      })),
    }));
  }

  // -------------------------------------------------------------------------
  // Decisions

  placeBet(seatId: string, amount: number): void {
    const seat = this.expectTurn('betting', seatId);
    const err = validateBet(amount, seat.chips, this.rules);
    if (err) throw new IllegalMoveError(err);
    seat.chips -= amount;
    seat.baseBet = amount;
    seat.hands = [newHand(amount)];
    this.emit({ type: 'bet', seatId, amount });
    this.turn++;
    if (this.turn >= this.seats.length) this.deal();
  }

  decideInsurance(seatId: string, take: boolean): void {
    const seat = this.expectTurn('insurance', seatId);
    const cost = seat.baseBet / 2;
    if (take) {
      seat.chips -= cost;
      seat.insuranceCost = cost;
    }
    this.emit({ type: 'insurance', seatId, taken: take, cost: take ? cost : 0 });
    this.turn++;
    this.nextInsuranceSeat();
  }

  act(seatId: string, action: Action): void {
    const seat = this.expectTurn('playing', seatId);
    const legal = this.legalFor(seat, this.handIdx);
    if (!legal.includes(action)) {
      throw new IllegalMoveError(`"${action}" is not legal here; legal: ${legal.join(', ')}`);
    }
    const hand = seat.hands[this.handIdx]!;
    this.emit({ type: 'action', seatId, handIndex: this.handIdx, action });

    switch (action) {
      case 'hit':
        this.dealTo(seat, this.handIdx);
        if (handValue(hand.cards).total >= 21) hand.done = true;
        break;
      case 'stand':
        hand.done = true;
        break;
      case 'double':
        seat.chips -= hand.bet;
        hand.bet *= 2;
        hand.doubled = true;
        this.dealTo(seat, this.handIdx);
        hand.done = true;
        break;
      case 'split': {
        seat.chips -= hand.bet;
        const moved = hand.cards.pop()!;
        const aces = moved.rank === 'A';
        hand.fromSplit = true;
        hand.splitAces = aces;
        const sibling: PlayerHand = { ...newHand(hand.bet), cards: [moved], fromSplit: true, splitAces: aces };
        seat.hands.splice(this.handIdx + 1, 0, sibling);
        this.emit({ type: 'split', seatId, handIndex: this.handIdx });
        // The current hand gets its second card now; the new hand gets its own when its turn comes.
        this.dealTo(seat, this.handIdx);
        break;
      }
      case 'surrender':
        hand.surrendered = true;
        hand.done = true;
        break;
    }
    this.advancePlay();
  }

  // -------------------------------------------------------------------------
  // Internals

  private expectTurn(phase: Phase, seatId: string): Seat {
    if (this.phase !== phase) throw new IllegalMoveError(`Not in the ${phase} phase (phase is ${this.phase})`);
    const seat = this.seats[this.turn]!;
    if (seat.id !== seatId) throw new IllegalMoveError(`It's ${seat.id}'s turn, not ${seatId}'s`);
    return seat;
  }

  private legalFor(seat: Seat, handIndex: number): Action[] {
    return legalActions(seat.hands[handIndex]!, { rules: this.rules, chips: seat.chips, handCount: seat.hands.length });
  }

  private emit(e: RoundEvent): void {
    this.events.push(e);
    this.onEvent?.(e);
  }

  private dealTo(seat: Seat, handIndex: number): void {
    const card = this.shoe.draw();
    seat.hands[handIndex]!.cards.push(card);
    this.emit({ type: 'playerCard', seatId: seat.id, handIndex, card });
  }

  private dealDealer(hidden: boolean): void {
    const card = this.shoe.draw();
    this.dealerCards.push(card);
    this.emit({ type: 'dealerCard', card: hidden ? null : card });
  }

  private deal(): void {
    this.phase = 'dealing';
    // Standard order: one card to each player, dealer up; again, dealer hole.
    for (const seat of this.seats) this.dealTo(seat, 0);
    this.dealDealer(false);
    for (const seat of this.seats) this.dealTo(seat, 0);
    this.dealDealer(true);

    if (this.rules.insurance && this.dealerUpcard!.rank === 'A') {
      this.phase = 'insurance';
      this.turn = 0;
      this.nextInsuranceSeat();
    } else {
      this.afterInsurance();
    }
  }

  /** Move `turn` to the next seat that can afford insurance, or finish the insurance phase. */
  private nextInsuranceSeat(): void {
    while (this.turn < this.seats.length) {
      const seat = this.seats[this.turn]!;
      if (seat.chips >= seat.baseBet / 2) return;
      this.turn++;
    }
    this.afterInsurance();
  }

  private afterInsurance(): void {
    const up = this.dealerUpcard!;
    if (this.rules.dealerPeek && (up.rank === 'A' || isTenValue(up))) {
      const bj = isBlackjack(this.dealerCards);
      this.dealerBlackjack = bj;
      this.emit({ type: 'peek', dealerBlackjack: bj });
      if (bj) {
        this.reveal();
        this.emit({ type: 'dealerDone', total: 21, bust: false, blackjack: true });
        this.settleAll();
        return;
      }
    }
    for (const seat of this.seats) {
      const hand = seat.hands[0]!;
      if (isBlackjack(hand.cards)) hand.done = true;
    }
    this.phase = 'playing';
    this.turn = 0;
    this.handIdx = 0;
    this.advancePlay();
  }

  /** Prepare a hand for play: deal a split hand its second card and auto-finish it if needed. */
  private prepareHand(seat: Seat, handIndex: number): void {
    const hand = seat.hands[handIndex]!;
    if (hand.done) return;
    if (hand.cards.length === 1) this.dealTo(seat, handIndex);
    if (handValue(hand.cards).total >= 21) {
      hand.done = true;
      return;
    }
    if (hand.splitAces && !this.rules.hitSplitAces) {
      const canResplit =
        this.rules.resplitAces &&
        isPair(hand.cards) &&
        hand.cards[0]!.rank === 'A' &&
        seat.hands.length < this.rules.maxHands &&
        seat.chips >= hand.bet;
      if (!canResplit) hand.done = true;
    }
  }

  /** Find the next hand that needs a decision, or move on to the dealer. */
  private advancePlay(): void {
    while (this.turn < this.seats.length) {
      const seat = this.seats[this.turn]!;
      while (this.handIdx < seat.hands.length) {
        this.prepareHand(seat, this.handIdx);
        if (!seat.hands[this.handIdx]!.done) return; // wait for a decision
        this.handIdx++;
      }
      this.turn++;
      this.handIdx = 0;
    }
    this.dealerTurn();
  }

  private reveal(): void {
    if (this.holeRevealed) return;
    this.holeRevealed = true;
    this.emit({ type: 'reveal', card: this.dealerCards[1]! });
  }

  private dealerTurn(): void {
    this.phase = 'dealer';
    this.reveal();
    this.dealerBlackjack = isBlackjack(this.dealerCards);

    // The dealer only draws if some hand is still live: not bust, surrendered or a paid natural.
    const live = this.seats.some((s) =>
      s.hands.some((h) => !h.surrendered && handValue(h.cards).total <= 21 && !isBlackjack(h.cards, h.fromSplit)),
    );
    if (live && !this.dealerBlackjack) {
      while (dealerShouldHit(this.dealerCards, this.rules)) this.dealDealer(false);
    }
    const { total } = handValue(this.dealerCards);
    this.emit({ type: 'dealerDone', total, bust: total > 21, blackjack: this.dealerBlackjack });
    this.settleAll();
  }

  private settleAll(): void {
    for (const seat of this.seats) {
      seat.hands.forEach((hand, i) => {
        const s = settleHand(hand, this.dealerCards, this.rules);
        hand.result = s.result;
        hand.payout = s.payout;
        hand.done = true;
        seat.chips += s.payout;
        this.emit({ type: 'handSettled', seatId: seat.id, handIndex: i, result: s.result, bet: hand.bet, payout: s.payout });
      });
      if (seat.insuranceCost > 0) {
        seat.insurancePayout = settleInsurance(seat.insuranceCost, this.dealerCards);
        seat.chips += seat.insurancePayout;
        this.emit({ type: 'insuranceSettled', seatId: seat.id, cost: seat.insuranceCost, payout: seat.insurancePayout });
      }
    }
    this.phase = 'complete';
    this.emit({ type: 'roundComplete' });
  }
}

function newHand(bet: number): PlayerHand {
  return { cards: [], bet, fromSplit: false, splitAces: false, doubled: false, surrendered: false, done: false };
}
