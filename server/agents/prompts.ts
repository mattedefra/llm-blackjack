// Builds what a model sees: a system prompt per seat, and a compact text
// description of the table for each decision. Only information a real player
// could see goes in here: never the hole card, the shoe order or future cards.

import { type Card, cardToString } from '../engine/cards';
import { describeHand, handValue } from '../engine/hand';
import type { Action, Rules } from '../engine/rules';

export const SAY_MAX = 200;

// ---------------------------------------------------------------------------
// Schemas. The action enum is built from the legal moves, so a backend that
// enforces the schema can't even produce an illegal move.

const SAY_SCHEMA = { anyOf: [{ type: 'string', maxLength: SAY_MAX }, { type: 'null' }] };

export function betSchema(minBet: number, maxBet: number, increment: number) {
  return {
    type: 'object',
    properties: { bet: { type: 'integer', minimum: minBet, maximum: maxBet, multipleOf: increment }, say: SAY_SCHEMA },
    required: ['bet', 'say'],
  };
}

export function insuranceSchema() {
  return { type: 'object', properties: { insurance: { type: 'boolean' }, say: SAY_SCHEMA }, required: ['insurance', 'say'] };
}

export function playSchema(legal: readonly Action[]) {
  return {
    type: 'object',
    properties: { action: { type: 'string', enum: [...legal] }, say: SAY_SCHEMA },
    required: ['action', 'say'],
  };
}

export function reactionSchema() {
  return { type: 'object', properties: { say: SAY_SCHEMA }, required: ['say'] };
}

// ---------------------------------------------------------------------------
// System prompts

/** How often this character talks, from the seat's chattiness (0–1). */
export function talkGuideline(chattiness: number): string {
  if (chattiness < 0.15) return 'You almost never speak: "say" is null on nearly every answer.';
  if (chattiness < 0.45) return 'You speak now and then, but most of the time "say" is null.';
  if (chattiness < 0.75) return 'You chat sometimes, but plenty of decisions pass in silence ("say": null).';
  return 'You are talkative, but you still skip plenty of turns ("say": null).';
}

const TALK_RULES = [
  'Table talk is unfiltered. You can be rude, crude, petty, smug, superstitious, paranoid, flirty, bitter or',
  'wildly off topic, and you can swear. Trash-talk the other players, the dealer, the casino, yourself.',
  'Overshare, hold grudges, start bits. You are a character, not an assistant: never be helpful or polite by default.',
  'Keep it short like real table talk: one or two sentences.',
  'Never repeat a line you or anyone else already said.',
  'When someone speaks to you directly by name, you answer them (in character, one short line).',
];

/**
 * How a seat bets and plays. Concrete rules work far better than vibes with small
 * models, so write them like "Always double on 11", not "plays boldly".
 */
export interface PlayStyle {
  /** Betting rules, shown in the system prompt and repeated on every bet. */
  bet?: string[];
  /** Playing rules (hit/stand/double/split/insurance), repeated on every play and insurance decision. */
  play?: string[];
  /** Mock bot that stands in for this seat with LLM_BACKEND=mock (e.g. "counter"). */
  mock?: string;
}

function styleBlock(style: PlayStyle | undefined): string[] {
  const bet = style?.bet ?? [];
  const play = style?.play ?? [];
  if (!bet.length && !play.length) return [];
  return [
    'How you play. This is who you are at the table: stick to it, even when the book says otherwise.',
    ...bet.map((r) => `- Betting: ${r}`),
    ...play.map((r) => `- Playing: ${r}`),
  ];
}

/** One-line reminder of the rules that apply to this decision, or nothing. */
function styleReminder(label: string, rules: string[] | undefined): string[] {
  return rules?.length ? [`${label}: ${rules.join(' ')}`] : [];
}

export function playerSystemPrompt(name: string, persona: string, chattiness = 0.5, style?: PlayStyle): string {
  return [
    `You are ${name}, a player at a casino blackjack table.`,
    persona.trim(),
    'You play to win money, in character. You may speak to the table, but only when you',
    'actually want to — silence is fine (use null).',
    ...styleBlock(style),
    talkGuideline(chattiness),
    ...TALK_RULES,
    'Always answer with JSON matching the schema you are given.',
  ].join('\n');
}

export function dealerSystemPrompt(name: string, persona: string, chattiness = 0.35): string {
  return [
    `You are ${name}, the dealer at a casino blackjack table.`,
    persona.trim(),
    'You deal by the house rules; you never decide anything about the cards and you never',
    'give players strategy advice. Otherwise you say whatever you like: you are bored, underpaid',
    'and have seen everything. Silence is fine too (use null).',
    talkGuideline(chattiness),
    ...TALK_RULES,
    'Always answer with JSON matching the schema you are given.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// The table as a player sees it

export interface ChatLine {
  speaker: string;
  text: string;
  kind: 'player' | 'dealer' | 'human' | 'system';
}

export interface PromptSeat {
  seatNo: number;
  name: string;
  isSelf: boolean;
  isHuman: boolean;
  chips: number;
  bet: number;
  insurance: number;
  hands: { cards: Card[]; bet: number; doubled: boolean; surrendered: boolean; fromSplit: boolean }[];
}

export interface TableSnapshot {
  rules: Rules;
  handNumber: number;
  shoe: { remaining: number; total: number };
  dealerName: string;
  /** Only the upcard (and the rest once revealed). Null cards are face down. */
  dealerCards: (Card | null)[];
  seats: PromptSeat[];
  chat: ChatLine[];
  /** Short strings like "won $50", newest last. */
  myRecentResults: string[];
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
const cardsText = (cards: readonly Card[]) => cards.map(cardToString).join(' ');

function handText(h: PromptSeat['hands'][number]): string {
  if (h.cards.length === 0) return '(no cards yet)';
  const notes: string[] = [];
  if (h.doubled) notes.push('doubled');
  if (h.surrendered) notes.push('surrendered');
  const desc = h.fromSplit && h.cards.length === 2 && handValue(h.cards).total === 21 ? 'hard 21' : describeHand(h.cards);
  return `${cardsText(h.cards)} (${desc})${notes.length ? ` [${notes.join(', ')}]` : ''}`;
}

function dealerText(s: TableSnapshot): string {
  if (s.dealerCards.length === 0) return `Dealer (${s.dealerName}): no cards yet`;
  const shown = s.dealerCards.map((c) => (c ? cardToString(c) : '[face down]')).join(' ');
  const visible = s.dealerCards.filter((c): c is Card => c !== null);
  const allUp = visible.length === s.dealerCards.length && visible.length >= 2;
  return `Dealer (${s.dealerName}) shows: ${shown}${allUp ? ` (${describeHand(visible)})` : ''}`;
}

export function describeTable(s: TableSnapshot): string {
  const decksLeft = Math.round((s.shoe.remaining / 52) * 2) / 2;
  const totalDecks = Math.round(s.shoe.total / 52);
  const lines: string[] = [
    `Hand #${s.handNumber}. Shoe: about ${decksLeft} of ${totalDecks} decks left.`,
    dealerText(s),
    'Players, in seat order (seat 1 acts first):',
  ];
  for (const seat of s.seats) {
    const who = seat.isSelf ? `${seat.name} (YOU)` : seat.isHuman ? `${seat.name} (human)` : seat.name;
    const bet = seat.bet ? `, bet ${money(seat.bet)}` : '';
    const ins = seat.insurance ? `, insurance ${money(seat.insurance)}` : '';
    const hands =
      seat.hands.length === 0
        ? ''
        : seat.hands.length === 1
          ? `, hand: ${handText(seat.hands[0]!)}`
          : `, hands: ${seat.hands.map((h, i) => `#${i + 1} ${handText(h)} bet ${money(h.bet)}`).join('; ')}`;
    lines.push(`  Seat ${seat.seatNo} ${who}: ${money(seat.chips)} in chips${bet}${ins}${hands}`);
  }
  if (s.chat.length) {
    lines.push('Recent table chat:');
    for (const c of s.chat.slice(-10)) lines.push(`  ${c.kind === 'system' ? '*' : `${c.speaker}:`} ${c.text}`);
  }
  if (s.myRecentResults.length) lines.push(`Your recent results: ${s.myRecentResults.slice(-5).join(', ')}.`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Per-decision user prompts

export function betPrompt(s: TableSnapshot, chips: number, maxBet: number, style?: PlayStyle): string {
  const r = s.rules;
  return [
    describeTable(s),
    '',
    // Only mention a personal cap when chips are the limit: stating the table max as "the most
    // you can bet" anchored every model to max bets.
    `Betting time. You have ${money(chips)} (everyone bought in for ${money(r.buyIn)}). Table limits ${money(r.minBet)}–${money(r.maxBet)}, in ${money(r.betIncrement)} steps${maxBet < r.maxBet ? `; with your chips you can bet at most ${money(maxBet)}` : ''}.`,
    `Blackjack pays ${r.blackjackPayout === 1.5 ? '3:2' : r.blackjackPayout === 1.2 ? '6:5' : `${r.blackjackPayout}:1`}. Dealer ${r.dealerHitsSoft17 ? 'hits' : 'stands on'} soft 17.`,
    ...styleReminder('How you bet', style?.bet),
    'Answer {"bet": <amount>, "say": <short line or null>}.',
  ].join('\n');
}

export function insurancePrompt(s: TableSnapshot, cost: number, style?: PlayStyle): string {
  return [
    describeTable(s),
    '',
    `The dealer shows an Ace. Insurance costs ${money(cost)} (half your bet) and pays 2:1 if the dealer has blackjack.`,
    ...styleReminder('How you play', style?.play),
    'Answer {"insurance": true or false, "say": <short line or null>}.',
  ].join('\n');
}

export function playPrompt(
  s: TableSnapshot,
  handIndex: number,
  handCount: number,
  legal: readonly Action[],
  style?: PlayStyle,
): string {
  const me = s.seats.find((x) => x.isSelf)!;
  const hand = me.hands[handIndex]!;
  const which = handCount > 1 ? ` — hand ${handIndex + 1} of ${handCount} (split)` : '';
  return [
    describeTable(s),
    '',
    `Your turn${which}: ${handText(hand)}, bet ${money(hand.bet)}.`,
    `Legal actions: ${legal.join(', ')}.`,
    ...styleReminder('How you play', style?.play),
    'Answer {"action": <one of the legal actions>, "say": <short line or null>}.',
  ].join('\n');
}

export function reactionPrompt(s: TableSnapshot, summary: string, opts: { addressedBy?: { name: string; text: string } } = {}): string {
  const lines = [describeTable(s), ''];
  if (opts.addressedBy) {
    lines.push(`${opts.addressedBy.name} just said to you: "${opts.addressedBy.text}"`);
    lines.push('They are talking to you, so answer them: one short line, in character.');
  } else {
    lines.push(`The round is over. ${summary}`);
    lines.push('You may comment on it, or stay silent. Most of the time, real players say nothing.');
  }
  lines.push('Answer {"say": <short line or null>}.');
  return lines.join('\n');
}

export type ChatMode =
  /** Someone said something; this character was named in it, or just overheard it. */
  | { type: 'reply'; from: { name: string; text: string }; addressed: boolean }
  /** The table went quiet: say whatever is on your mind. */
  | { type: 'banter' };

/** Live table talk, outside any decision. `wildcard` pushes the line somewhere unhinged. */
export function chatPrompt(s: TableSnapshot, mode: ChatMode, wildcard?: string): string {
  const lines = [describeTable(s), ''];
  if (mode.type === 'reply') {
    if (mode.addressed) {
      lines.push(`${mode.from.name} just said to you: "${mode.from.text}"`);
      lines.push('They are talking to you, so answer them: one short line, in character.');
    } else {
      lines.push(`${mode.from.name} just said: "${mode.from.text}"`);
      lines.push('You overheard it and you feel like chiming in. Reply to them, heckle them, or take it somewhere else.');
    }
  } else {
    lines.push('The table has gone quiet for a bit. Say whatever is on your mind: the game, someone at this table,');
    lines.push('the dealer, your life, a theory you have. Talk to someone by name if you like.');
  }
  if (wildcard) lines.push(`This time, go off the rails: ${wildcard}`);
  lines.push('Answer {"say": <short line or null>}.');
  return lines.join('\n');
}

/** Nudges for the occasional unhinged line. One is picked at random per wild call. */
export const WILDCARDS = [
  'say something completely unhinged.',
  'share a deranged conspiracy theory about this casino, the shoe or the dealer.',
  'make a wildly inappropriate personal confession nobody asked for.',
  'insult someone at the table in the most creative, petty way you can.',
  'announce a bizarre superstition and demand that everyone follow it.',
  'say a total non sequitur about something that happened to you this week.',
  'accuse someone at the table of something absurd.',
  'get way too emotional about a card.',
  'threaten the shoe. Out loud.',
  'reveal a strange secret ambition.',
  'make an outrageous bet with someone at the table about something that is not blackjack.',
  'start an argument about something that does not matter at all.',
];

/** Clean up a model's line: trim, collapse whitespace, cap length, empty → null. */
export function cleanSay(say: unknown): string | null {
  if (typeof say !== 'string') return null;
  let t = say.replace(/\s+/g, ' ').trim();
  if (!t || /^(null|none|\.\.\.|…)$/i.test(t)) return null;
  if (t.length > SAY_MAX) t = `${t.slice(0, SAY_MAX - 1).trimEnd()}…`;
  return t;
}
