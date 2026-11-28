# Setup

Needs Node ≥ 20. Then pick one of three ways to give the table its models:

| Option | Download | Good for |
|---|---|---|
| [A. Bundled models](#a-bundled-models-llamacpp) | ~23 GB (8 GGUF files) | The intended cast: each character on its own small model |
| [B. Your own models](#b-your-own-models) | Nothing new | You already run Ollama, LM Studio, mlx_lm or any OpenAI-compatible server |
| [C. Offline mock](#c-offline-mock) | Nothing | Trying the game or hacking on the UI with no LLM at all |

```bash
npm install
```

## A. Bundled models (llama.cpp)

```bash
brew install llama.cpp
npm run models:download     # the GGUF files in config/models.json, into models/
npm run llm                 # terminal 1: llama.cpp router serving every downloaded model
npm run dev                 # terminal 2: game server + web app, open http://localhost:5173
```

You can download only some of them: `npm run models:download -- qwen3.5-2b lfm3-1.7b`. The seats in `config/seats.json` name these model ids, so either download every model it uses or combine this with `LLM_MODEL` (below).

## B. Your own models

Point the game at a server you already run and tell it which model(s) to seat. The names, personas and portraits stay the same; only the model behind them changes.

**1. Pick the backend**

| Server | Settings |
|---|---|
| Ollama | `LLM_BACKEND=ollama` (uses `OLLAMA_HOST`, default `http://localhost:11434`) |
| LM Studio | `LLM_BACKEND=openai LLM_URL=http://127.0.0.1:1234/v1` |
| mlx_lm.server, vLLM, llama-server, … | `LLM_BACKEND=openai LLM_URL=http://<host>:<port>/v1` |
| A hosted OpenAI-compatible API | as above, plus `LLM_API_KEY=...` |

**2. Pick the models**, using the names your server lists (`ollama list`, or `GET <LLM_URL>/models`):

- One model for everyone: `LLM_MODEL=llama3.2:3b`
- Several: `LLM_MODEL=qwen3:4b,gemma3:4b,llama3.2:3b`. The dealer gets the first; the players get the list in turn.

```bash
LLM_BACKEND=ollama LLM_MODEL=llama3.2:3b npm run dev
```

Check it before playing: `npm run smoke` sends one decision to each model and reports whether it answered validly and how fast.

**Per-seat control.** To give each character a specific model (or change personas, chattiness, who sits where), copy the seats file and edit the copy:

```bash
cp config/seats.json config/seats.local.json
```

`config/seats.local.json` is gitignored and is used instead of `config/seats.json` whenever it exists. `SEATS_CONFIG=path/to/file.json` points at any other file. `LLM_MODEL`, if set, still overrides the models in it.

Small models (1–9B) are what the prompts are tuned for. Models with a "thinking" mode are asked not to think; very slow models make the table drag, so watch the latency in `npm run smoke`.

## C. Offline mock

```bash
LLM_BACKEND=mock npm run dev
```

Rule-based bots take every seat. Table Talk is canned.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `LLM_BACKEND` | `llamacpp` | `llamacpp`, `ollama`, `openai` or `mock` |
| `LLM_MODEL` | (unset) | Model name, or comma-separated list, to seat instead of the configured ones |
| `LLM_URL` | (unset) | Base URL for the `openai` backend, ending in `/v1` |
| `LLM_API_KEY` | (unset) | Bearer key for the `openai` backend |
| `OLLAMA_HOST` | `http://localhost:11434` | Ollama server |
| `LLAMA_URL` / `LLAMA_PORT` | `http://127.0.0.1:8089/v1` | Where `npm run llm` serves |
| `SEATS_CONFIG` | `config/seats.local.json` if present, else `config/seats.json` | Seats file |
| `GAME_PORT` | `3017` | Game server port |
