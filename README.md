# LLM Blackjack

Casino blackjack at a table of small local LLMs. The full design is in [llm-blackjack-spec.md](llm-blackjack-spec.md).

## Setup

Needs Node ≥ 20. If you already run Ollama, LM Studio or another local model server, there's nothing to configure: the game finds it and seats its models. Otherwise use the bundled cast of small models (llama.cpp, ~23 GB download), or play against offline bots. See [SETUP.md](SETUP.md).

## Play in the browser

```bash
npm install
npm run llm                 # terminal 1 (bundled models only): llama.cpp router
npm run dev                 # terminal 2: game server + web app, open http://localhost:5173
```

With your own server running (Ollama, LM Studio, …) skip terminal 1: `npm run dev` finds it. Pick, test and save models per character in the lobby ([details](SETUP.md#the-lobby)).

Bet with the chip buttons and hit **Deal** (Enter). On your turn: **H**it, **S**tand, **D**ouble, s**P**lit, su**R**render; **Y**/**N** for insurance. Table Talk is live: say anything and someone answers (name a person — "Marco, is this shoe hot?" — to pick who). The models also talk to each other and pipe up when the table goes quiet, and their talk is unfiltered: now and then a line is pushed deliberately off the rails. The `chat` block in `config/seats.json` sets how much: calls per minute, quiet seconds before banter, follow-up and unhinged chances.

Offline, with no models at all: `LLM_BACKEND=mock npm run dev`. `npm start` builds the web app and serves everything from http://127.0.0.1:3017.

## Watch in the terminal

```bash
npm run play -- --rounds 3  # models only, no human seat
```

## Art

The character portraits in `web/public/art/characters/` are rendered with Blender from `art/characters.py` (primitives, toon shading, outlines). Re-render them with `npm run art` (needs Blender on the PATH).

## Tools

| Command | What it does |
|---|---|
| `npm test` | Unit tests (engine, agents, providers) |
| `npm run sim -- --hands 1000000` | Simulate mock bots; basic strategy should lose ~0.36% |
| `npm run eval` | Score every model on 60 seeded play decisions: basic-strategy agreement, howlers, validity, latency |
| `npx tsx scripts/chat-demo.mts` | Live chat with real models, no cards: a few lines from you, then the table on its own |
| `npm run smoke` | One decision per configured model: is it up, valid, and fast? |

## Backends

Detected automatically. To pin one: `llamacpp`, `ollama`, `openai` (any OpenAI-compatible server) or `mock`, with `--backend` or `LLM_BACKEND`. All options are in [SETUP.md](SETUP.md).

## Config

- `config/rules.json`: house rules.
- `config/seats.json`: who sits where (model id, persona, chattiness, play `style`) and the dealer. A `style` holds concrete `bet` and `play` rules the model is told to stick to, plus the `mock` bot that stands in for the seat offline. A gitignored `config/seats.local.json` takes its place when present.
- `config/models.json`: local models (Hugging Face repo and file) and llama.cpp router settings. Model ids here are the names `seats.json` uses.
