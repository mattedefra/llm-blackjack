# LLM Blackjack

Casino blackjack at a table of small local LLMs. The full design is in [llm-blackjack-spec.md](llm-blackjack-spec.md).

## Setup

Needs Node ≥ 20 and, for real models, [llama.cpp](https://github.com/ggml-org/llama.cpp).

```bash
npm install
brew install llama.cpp
npm run models:download     # the GGUF files in config/models.json, into models/ (~23 GB for all 8)
```

## Play in the browser

```bash
npm run llm                 # terminal 1: llama.cpp router serving every downloaded model
npm run dev                 # terminal 2: game server + web app, open http://localhost:5173
```

Bet with the chip buttons and hit **Deal** (Enter). On your turn: **H**it, **S**tand, **D**ouble, s**P**lit, su**R**render; **Y**/**N** for insurance. Type in Table Talk to chat; name someone ("Marco, is this shoe hot?") and they answer.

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
| `npm run smoke` | One decision per configured model: is it up, valid, and fast? |

## Backends

`llamacpp` is the default. Pick another with `--backend` or `LLM_BACKEND`:

- `ollama`: a running Ollama server (model names like `qwen3.5:9b`).
- `openai`: any OpenAI-compatible server, e.g. LM Studio or `mlx_lm.server`. Set `LLM_URL=http://127.0.0.1:1234/v1`.
- `mock`: offline bots.

## Config

- `config/rules.json`: house rules.
- `config/seats.json`: who sits where (model id, persona, chattiness) and the dealer.
- `config/models.json`: local models (Hugging Face repo and file) and llama.cpp router settings. Model ids here are the names `seats.json` uses.
