// Cards, a seeded RNG and the shoe. Pure logic, no I/O.

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const;
export const SUITS = ['S', 'H', 'D', 'C'] as const;

export type Rank = (typeof RANKS)[number];
export type Suit = (typeof SUITS)[number];

export interface Card {
  rank: Rank;
  suit: Suit;
}

/** Blackjack value of a single card. Aces count 1 here; hand.ts decides when an ace is 11. */
export function cardValue(card: Card): number {
  if (card.rank === 'A') return 1;
  if (card.rank === 'J' || card.rank === 'Q' || card.rank === 'K') return 10;
  return Number(card.rank);
}

export function isTenValue(card: Card): boolean {
  return cardValue(card) === 10;
}

const SUIT_SYMBOLS: Record<Suit, string> = { S: '♠', H: '♥', D: '♦', C: '♣' };

export function cardToString(card: Card): string {
  return `${card.rank}${SUIT_SYMBOLS[card.suit]}`;
}

/** Parse "AS", "10H", "kd", or a bare rank like "K" (suit defaults to spades). */
export function parseCard(text: string): Card {
  const t = text.trim().toUpperCase();
  const m = /^(A|K|Q|J|10|[2-9])([SHDC])?$/.exec(t);
  if (!m) throw new Error(`Cannot parse card "${text}"`);
  return { rank: m[1] as Rank, suit: (m[2] ?? 'S') as Suit };
}

/** Parse a space-separated list of cards: "A K 5H 10D". */
export function parseCards(text: string): Card[] {
  return text.trim().split(/\s+/).filter(Boolean).map(parseCard);
}

// ---------------------------------------------------------------------------
// Seeded RNG (mulberry32): fast, deterministic, good enough for card games.

export type Rng = () => number;

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleInPlace<T>(items: T[], rng: Rng): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i]!;
    items[i] = items[j]!;
    items[j] = tmp;
  }
  return items;
}

export function freshDecks(decks: number): Card[] {
  const cards: Card[] = [];
  for (let d = 0; d < decks; d++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) cards.push({ rank, suit });
    }
  }
  return cards;
}

// ---------------------------------------------------------------------------
// Shoe

export class Shoe {
  private cards: Card[] = [];
  private position = 0;
  private cutIndex = Infinity;
  /** True once the cut card has come out. The table reshuffles after the current round. */
  cutCardReached = false;
  /** How many times this shoe has been shuffled (including the first). */
  shuffles = 0;

  private constructor(
    private readonly decks: number,
    private readonly penetration: number,
    private readonly rng: Rng | null,
  ) {}

  /** A normal randomly shuffled shoe. */
  static create(opts: { decks: number; penetration: number; rng: Rng }): Shoe {
    const shoe = new Shoe(opts.decks, opts.penetration, opts.rng);
    shoe.shuffle();
    return shoe;
  }

  /**
   * A stacked shoe that deals exactly these cards in order, for tests and replays.
   * Throws if more cards are drawn than were stacked. `cutAfter` optionally places the
   * cut card after that many cards.
   */
  static stacked(cards: Card[], cutAfter = Infinity): Shoe {
    const shoe = new Shoe(1, 1, null);
    shoe.cards = [...cards];
    shoe.cutIndex = cutAfter;
    shoe.shuffles = 1;
    return shoe;
  }

  shuffle(): void {
    if (!this.rng) throw new Error('A stacked shoe cannot be reshuffled');
    this.cards = shuffleInPlace(freshDecks(this.decks), this.rng);
    this.position = 0;
    // Cut card placement with a little jitter (±2% of the shoe), like a real dealer.
    const jitter = Math.round((this.rng() - 0.5) * 0.04 * this.cards.length);
    this.cutIndex = Math.round(this.cards.length * this.penetration) + jitter;
    this.cutCardReached = false;
    this.shuffles++;
  }

  /** Reshuffle between rounds if the cut card came out. Returns true if it shuffled. */
  reshuffleIfNeeded(): boolean {
    if (!this.cutCardReached) return false;
    this.shuffle();
    return true;
  }

  draw(): Card {
    if (this.position >= this.cards.length) {
      // Only possible with extreme penetration or a stacked shoe. A real dealer would
      // shuffle the discards; we start a fresh shoe, which is close enough.
      if (!this.rng) throw new Error('Stacked shoe ran out of cards');
      this.shuffle();
    }
    const card = this.cards[this.position++]!;
    if (this.position >= this.cutIndex) this.cutCardReached = true;
    return card;
  }

  get remaining(): number {
    return this.cards.length - this.position;
  }

  get total(): number {
    return this.cards.length;
  }

  /** Fraction of the shoe dealt so far (0–1), like eyeballing the discard tray. */
  get depth(): number {
    return this.cards.length === 0 ? 0 : this.position / this.cards.length;
  }
}
