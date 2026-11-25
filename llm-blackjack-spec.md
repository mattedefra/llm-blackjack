# LLM Blackjack Table: Project Spec

A local web game where you play real casino blackjack at a table with several local LLMs, each in its own seat. The dealer is played by an LLM too. The models make their own decisions and chat in text bubbles when they feel like it. A persistent leaderboard tracks which model is the best gambler.

Everything runs on your machine through [Ollama](https://ollama.com). No API keys, no cloud.

> **How to use this file:** create an empty project folder, put this file in it (as `SPEC.md`, or `CLAUDE.md` if you use Claude Code), and build it milestone by milestone (see the end). For example: "Read SPEC.md and implement Milestone 1."

---

## 1. Core principles

1. **The code is the casino.** The game engine deals cards, enforces every rule, computes legal moves and settles bets. LLMs never touch game state.
2. **LLMs only decide and talk.** On their turn a model receives what a real player at the table could see and returns a move from the list of legal moves, plus an optional line of chat.
3. **Fair information.** No model ever sees the dealer's hole card, the shoe order or the future cards.
4. **Talking is optional.** Every response has a `say` field that may be `null`. Silence is a valid choice and part of a character's personality.
5. **Pure blackjack.** No tutorial, no hints, no coach. The game is for people who already know how to play.

---

## 2. House rules (standard US casino, Vegas Strip style)

| Rule | Setting |
|---|---|
| Decks | 6-deck shoe |
| Penetration | Cut card at ~75%, reshuffle after the round in which it comes out |
| Dealer | **Stands on soft 17 (S17)** |
| Blackjack payout | **3:2** |
| Dealer peek | Dealer checks for blackjack when showing an Ace or a 10-value card |
| Insurance | Offered when the dealer shows an Ace. Costs up to half the bet, pays 2:1 |
| Double down | On any first two cards. Doubling after a split (DAS) is allowed |
| Split | Pairs (any two 10-value cards count as a pair), up to 3 splits (4 hands) |
| Split aces | One card each, no re-splitting aces. 21 on a split ace is not a blackjack (pays 1:1) |
| Surrender | **Late surrender**: on the first two cards only, not after a split, returns half the bet |
| Table limits | Min $10, max $500, bets in $5 increments |
| Buy-in | $1,000 for every seat (configurable) |

All of these values live in one `rules` config object so variants (H17, 6:5, no surrender, etc.) can be added later.

### Round flow
1. **Betting:** each seat in order (human included) places a bet. A model may also say something.
2. **Deal:** two cards to each player face up. The dealer gets one up and one hole card.
3. **Insurance:** if the dealer shows an Ace, each player is asked whether to take insurance.
4. **Peek:** if the dealer has blackjack, the round settles immediately.
5. **Player turns** in seat order. A player acts until they stand, bust, double, surrender or reach 21. Split hands are played one at a time.
6. **Dealer turn:** reveal the hole card, then hit until 17 or more (stand on soft 17). The dealer skips this step if all players have busted or surrendered.
7. **Settlement:** payouts and chip updates.
8. **Reactions:** each model gets one optional chance to comment on the round, and the dealer may comment too.
9. **Table check:** a seat with less than the table minimum leaves the table. In the settings the user can let a new model take the seat, or leave it empty.

The session lasts until the human cashes out or goes broke. There is no "winner", as in a real casino. Results are written to the leaderboard.

---

## 3. Tech stack

- **Language:** TypeScript everywhere.
- **Server:** Node.js (≥ 20) with Fastify (or Express), plus a WebSocket that streams table events to the browser.
- **Frontend:** React + Vite.
- **Storage:** SQLite (`better-sqlite3`) in `data/blackjack.db` for stats and session history.
- **LLM backend:** Ollama at `http://localhost:11434` through a small provider interface, so LM Studio or any other OpenAI-compatible local server can be added.
- **Tests:** Vitest.

### Suggested layout
```
llm-blackjack/
├─ SPEC.md
├─ package.json
├─ config/
│  ├─ rules.json          # house rules
│  └─ seats.json          # who sits where: model + persona
├─ server/
│  ├─ engine/             # pure game logic, no I/O
│  │  ├─ cards.ts         # card, shoe, seeded RNG
│  │  ├─ hand.ts          # hand value, soft/hard, blackjack, bust
│  │  ├─ rules.ts         # legal actions for a given state
│  │  ├─ round.ts         # round state machine
│  │  └─ settle.ts        # payouts
│  ├─ agents/
│  │  ├─ provider.ts      # LLMProvider interface
│  │  ├─ ollama.ts        # Ollama implementation
│  │  ├─ mock.ts          # random/basic-strategy bots for tests and offline dev
│  │  ├─ prompts.ts       # builds the prompt for each decision
│  │  └─ agent.ts         # calls provider, validates, retries, falls back
│  ├─ stats/
│  │  ├─ db.ts
│  │  └─ basicStrategy.ts # reference chart, only used to MEASURE deviations
│  ├─ table.ts            # orchestrates rounds, human input, events
│  └─ index.ts            # HTTP + WebSocket server
├─ web/
│  └─ src/                # React UI
└─ tests/
```

---

## 4. Ollama integration

### Setup (for the user)
```bash
# install Ollama from https://ollama.com, then pull a few models, e.g.:
ollama pull llama3.2:3b
ollama pull qwen3:8b
ollama pull gemma3:4b
ollama pull mistral:7b
ollama pull phi4-mini
```
Model tags change over time. Check `ollama list` and the Ollama library for what's current.

To keep several models loaded at once, so seats don't wait for model swaps:
```bash
OLLAMA_MAX_LOADED_MODELS=5 OLLAMA_KEEP_ALIVE=30m ollama serve
```

### API calls used
- `GET /api/tags`: list installed models (fills the seat dropdowns in settings).
- `POST /api/chat` with:
  ```json
  {
    "model": "qwen3:8b",
    "messages": [{ "role": "system", "content": "..." }, { "role": "user", "content": "..." }],
    "format": { "...JSON schema for this decision..." },
    "stream": false,
    "options": { "temperature": 0.8 },
    "keep_alive": "30m"
  }
  ```
  The response text is in `message.content` and must be parsed as JSON.

### Provider interface
```ts
interface LLMProvider {
  listModels(): Promise<string[]>;
  decide<T>(req: {
    model: string;
    system: string;
    user: string;
    schema: object;      // JSON schema for the expected answer
    timeoutMs: number;
  }): Promise<{ raw: string; parsed: T | null; ms: number }>;
}
```

### Hardware guide (rough)
| Machine | Realistic table |
|---|---|
| 8 GB RAM | 2–3 seats with 1–3B models, expect model-swap delays |
| 16 GB RAM / 8 GB VRAM | 3–4 seats with 3–8B models |
| 32 GB+ RAM / 16 GB+ VRAM, or Apple Silicon with 32 GB+ | 5 seats with 7–14B models, all kept loaded |

---

## 5. Agent protocol

### Decision types
Each decision is one `/api/chat` call with its own JSON schema. **The `action` enum is built dynamically from the legal moves**, so the model can't even express an illegal move when the backend enforces the schema.

| Decision | Schema |
|---|---|
| Bet | `{ "bet": integer, "say": string \| null }` |
| Insurance | `{ "insurance": boolean, "say": string \| null }` |
| Play | `{ "action": "hit" \| "stand" \| "double" \| "split" \| "surrender", "say": string \| null }`, only the legal moves |
| Reaction | `{ "say": string \| null }` |

`say` is limited to ~200 characters, and the engine truncates anything longer.

### What a model sees (user prompt)
Written as clear, compact text, not raw JSON:
- Its name, chips, current bet, and its hand(s) with total and soft/hard.
- The dealer's upcard.
- The other players' visible cards, bets and chip counts.
- The legal actions for this decision.
- Running context: hand number, cards left in the shoe (approximate, like a real discard tray), the last ~10 chat lines, and a one-line summary of its last few results.

Models are **not** given basic strategy or any advice. How they play is up to them.

### System prompt (per seat)
```
You are {name}, a player at a casino blackjack table.
{persona}
You play to win money, in character. You may speak to the table, but only when you
actually want to — silence is fine. Keep anything you say short, like real table talk.
Always answer with JSON matching the schema you are given.
```

### Validation, retries, fallbacks
1. Parse the JSON. Check the action is legal, the bet is within limits, a multiple of $5 and no more than the player's chips.
2. If the answer is invalid, **retry once** with a short error message appended ("`split` is not legal here; legal: hit, stand").
3. If it's still invalid or times out (default 30 s), apply a **fallback**: stand on a play, the table minimum on a bet, no insurance, silence on a reaction. Count it as a **blunder** in stats. The dealer may comment on it.
4. Log every raw response for debugging, in a `debug` table or a JSONL file.

### Latency control
- Bet, play and insurance decisions are sequential, as at a real table.
- Reaction calls run **in parallel** after settlement. Each seat has a `chattiness` value (0–1). A seat only gets a reaction call with that probability, which saves time and keeps quiet characters quiet.
- A "Thinking…" indicator shows on the seat whose turn it is.
- A table speed setting adds a minimum delay between actions so the game is readable.

---

## 6. Seats and personas

`config/seats.json`:
```json
{
  "dealer": {
    "name": "Marco",
    "model": "mistral:7b",
    "persona": "A dry, seen-it-all Vegas dealer. Professional, occasionally sarcastic. Never gives advice.",
    "chattiness": 0.35
  },
  "seats": [
    { "seat": 1, "name": "Vince",  "model": "qwen3:8b",    "chattiness": 0.6,
      "persona": "A smug self-proclaimed card counter. Talks about 'the count' constantly, often wrongly." },
    { "seat": 2, "name": "Dolores","model": "llama3.2:3b", "chattiness": 0.8,
      "persona": "A superstitious retiree with lucky rituals. Hates when people take the dealer's bust card." },
    { "seat": 3, "human": true },
    { "seat": 4, "name": "Kenji",  "model": "gemma3:4b",   "chattiness": 0.05,
      "persona": "A silent professional. Speaks maybe once an hour; when he does, it matters." },
    { "seat": 5, "name": "Tiff",   "model": "phi4-mini",   "chattiness": 0.7,
      "persona": "A first-timer on a bachelorette weekend, playing on vibes and adrenaline." }
  ]
}
```
- Seats are numbered from the dealer's left (seat 1 = "first base", acts first).
- The human chooses their seat.
- The dealer model **only talks**: at reactions and on notable events (blackjack, a big double, a blunder, someone going broke). Its card play is always the fixed S17 rules.
- The settings screen lets the user assign any installed model to any seat and edit personas.

### Human chat
The human can type into the table chat at any time. Messages go into the shared chat log every model sees. If a message names a seat ("Vince, really?"), that seat gets a reaction call right away, regardless of its chattiness.

---

## 7. UI

- **Table view:** a green felt arc of seats around the dealer. For each seat: name, model tag (small), chips, bet and cards, with split hands side by side.
- **Speech bubbles:** appear above the speaker for a few seconds, then fade. They're also appended to the chat log.
- **Chat panel:** the full table chat (players, dealer, system lines such as "Vince doubles"), with the human's input box.
- **Human controls:** bet input with chip buttons ($5, $25, $100, $500), then Hit, Stand, Double, Split and Surrender buttons. Only the legal ones are enabled. Insurance appears as a yes/no prompt.
- **Keyboard shortcuts:** H hit, S stand, D double, P split, R surrender.
- **Shoe indicator:** roughly how deep into the shoe the game is.
- **Leaderboard screen:** the stats in section 8.
- **Settings screen:** seats, models, personas, chattiness, house rules, table speed and buy-in.
- Render all model output as **plain text**, never as HTML.

---

## 8. Stats and leaderboard

Stats are recorded **per model** (and per persona) across all sessions, plus one row for the human:

| Stat | Notes |
|---|---|
| Hands played | |
| Net result / ROI | Net winnings ÷ total amount wagered |
| Win / loss / push % | |
| Blackjacks, busts | |
| Doubles and splits (count and success rate) | |
| Surrenders, insurance taken | |
| **Basic-strategy deviation rate** | Share of play decisions that differ from the basic-strategy chart for these rules. Measured only, never shown to models |
| **Blunders** | Invalid or timed-out responses |
| Avg decision time | |
| Times gone broke | |
| Chattiness (observed) | Lines spoken per hand |

The leaderboard sorts by ROI by default. Also keep a per-session history: who sat, their final chips, and notable hands.

---

## 9. Testing

- The **engine is pure and deterministic.** It uses a seeded RNG so any shoe can be replayed.
- Unit tests cover:
  - hand values (multiple aces, soft to hard transitions)
  - blackjack vs a 21 made of three or more cards
  - a 21 on split aces not counting as blackjack
  - dealer S17 behaviour
  - peek and insurance settlement
  - double, split and DAS rules, resplit limits
  - late surrender
  - payouts with $X.50 amounts
  - reshuffling at the cut card
- **Mock provider:** returns random legal moves or perfect basic strategy, plus canned chat lines. The whole game runs and can be developed without Ollama, and it makes fast automated simulations possible (e.g. 10,000 hands of basic strategy, where the house edge should come out around 0.3–0.5%).
- An **Ollama smoke test** sends one decision to each configured model and reports response time and validity.

---

## 10. Milestones

1. **Engine:** cards, shoe, hands, legal actions, the round state machine, settlement and full unit tests. A CLI script simulates N hands with mock bots and prints results.
2. **Agents:** the provider interface, Ollama provider, prompt builder, schema-constrained decisions, validation, retries and fallbacks. A CLI mode runs a full round with real local models and prints decisions and chat to the terminal.
3. **Server + basic UI:** WebSocket event stream, table view, human betting and play controls.
4. **Table talk:** speech bubbles, chat panel, human chat input, reaction phase, chattiness, the dealer's personality, and seats reacting when the human addresses them by name.
5. **Stats:** SQLite tables, stat collection, basic-strategy deviation tracking, leaderboard screen, session history.
6. **Settings and polish:** model/seat/persona editor, rules editor, table speed, seats leaving when broke and new models sitting down, card and chip animations, keyboard shortcuts.

## 11. Future ideas
- **Tournament mode:** fixed number of hands, highest chip count wins. The standard casino blackjack tournament format.
- **Model vs model simulation:** no human, run 1,000 hands headless and rank the models.
- Rule variants: H17, 6:5 payouts, single-deck pitch game.
- Side bets: 21+3, Perfect Pairs.
- A memory between sessions, so models remember the human and hold grudges.
