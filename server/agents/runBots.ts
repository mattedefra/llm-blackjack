// Drive a Round to completion with mock bots. Used by the simulator and tests.

import type { Round } from '../engine/round';
import type { Bot } from './mock';

export function playRoundWithBots(round: Round, bots: Record<string, Bot>): void {
  for (let pending = round.pending(); pending; pending = round.pending()) {
    const bot = bots[pending.seatId];
    if (!bot) throw new Error(`No bot for seat ${pending.seatId}`);
    const seat = round.seat(pending.seatId);
    switch (pending.type) {
      case 'bet':
        round.placeBet(
          pending.seatId,
          bot.bet({ chips: seat.chips, minBet: pending.minBet, maxBet: pending.maxBet, increment: round.rules.betIncrement }),
        );
        break;
      case 'insurance':
        round.decideInsurance(pending.seatId, bot.insurance({ cost: pending.cost, chips: seat.chips }));
        break;
      case 'play':
        round.act(
          pending.seatId,
          bot.play({ cards: seat.hands[pending.handIndex]!.cards, dealerUp: round.dealerUpcard!, legal: pending.legal }),
        );
        break;
    }
  }
}
