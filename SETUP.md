# Setup

Needs Node ≥ 20.

```bash
npm install
npm run dev                 # open http://localhost:5173
```

That's it if you already run a local model server. The game checks the usual local ports, uses the server with the most chat models, and puts its models at the table:

| Runtime | Where it looks |
|---|---|
| This repo's llama.cpp router (`npm run llm`) | `127.0.0.1:8089` |
| Ollama | `localhost:11434` (or `OLLAMA_HOST`) |
| LM Studio | `127.0.0.1:1234` (turn on its local server) |
| llama-server, mlx_lm.server, LocalAI | `127.0.0.1:8080` |
| vLLM | `127.0.0.1:8000` |
| Jan | `127.0.0.1:1337` |
| text-generation-webui / KoboldCpp | `127.0.0.1:5000` / `5001` |
| GPT4All | `127.0.0.1:4891` |

If none of them answers, rule-based bots play so the game still runs. Start a server and press **Rescan** in the lobby.

## The lobby

- **Model per character.** Each character has a dropdown of the server's chat models. Characters whose configured model the server lacks are **auto-picked**: small models first, a different model per seat where possible, models over 14B only if there's nothing smaller. Embedding, reranker and speech models are skipped.
- **Test.** One real decision with that model. It reports the time per decision, warns when a model is slow enough to make the table drag (over 5 s), and flags models that time out or answer badly.
- **Server.** If several servers are running, pick one from the list.
- **Save this table.** Writes your picks to `config/seats.local.json` (gitignored), which replaces `config/seats.json` from then on.

## Bundled models (llama.cpp)

The intended cast: each character on its own small model, about 23 GB in total.

```bash
brew install llama.cpp
npm run models:download     # the GGUF files in config/models.json, into models/
npm run llm                 # terminal 1: llama.cpp router serving every downloaded model
npm run dev                 # terminal 2
```

You can download only some: `npm run models:download -- qwen3.5-2b lfm3-1.7b`. Seats whose model is missing get auto-picked from the ones you have.

## Configuring it by hand

Nothing below is needed for the defaults; it's for scripts, remote servers and hosted APIs.

- **Pin a server**: `LLM_BACKEND=ollama`, or `LLM_URL=http://host:port/v1` for any OpenAI-compatible server (plus `LLM_API_KEY` for a hosted API). This turns off detection.
- **Pin models**: `LLM_MODEL=llama3.2:3b` seats one model everywhere; `LLM_MODEL=qwen3:4b,gemma3:4b` gives the dealer the first and the players the list in turn. Names are exactly what the server lists. This turns off auto-pick and the lobby dropdowns, so a typo shows up as a missing model.
- **Edit the cast**: copy `config/seats.json` to `config/seats.local.json` and change models, personas, chattiness or who sits where. `SEATS_CONFIG=path/to/file.json` points at any other file.
- **Mock bots on purpose**: `LLM_BACKEND=mock npm run dev`.

The terminal tools detect servers the same way: `npm run smoke` sends one decision to each seated model and reports validity and speed; `npm run play` plays rounds with no human seat.

Small models (1–9B) are what the prompts are tuned for. Models with a "thinking" mode are asked not to think.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `LLM_BACKEND` | (detect) | `llamacpp`, `ollama`, `openai` or `mock` |
| `LLM_URL` | (unset) | Base URL of an OpenAI-compatible server, ending in `/v1`; implies `openai` |
| `LLM_API_KEY` | (unset) | Bearer key for the `openai` backend |
| `LLM_MODEL` | (unset) | Model name, or comma-separated list, to seat instead of the configured ones |
| `OLLAMA_HOST` | `http://localhost:11434` | Ollama server |
| `LLAMA_URL` / `LLAMA_PORT` | `http://127.0.0.1:8089/v1` | Where `npm run llm` serves |
| `MOCK_LATENCY_MS` | `0` | Delay for each `mock` answer, to imitate a slow model |
| `SEATS_CONFIG` | `config/seats.local.json` if present, else `config/seats.json` | Seats file |
| `GAME_PORT` / `WEB_PORT` | `3017` / `5173` | Game server and dev web server ports |
