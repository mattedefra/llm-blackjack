# AGENTS.md

Notes for coding agents working in this repository.

## Helping someone set up or run the game

Follow [SETUP.md](SETUP.md). Before downloading anything, ask which setup the person wants:

- **Bundled models**: llama.cpp plus ~23 GB of GGUF files (`npm run models:download`). Don't start this download without a clear yes.
- **Their own models**: an Ollama, LM Studio or other OpenAI-compatible server they already run. Set `LLM_BACKEND` (and `LLM_URL` for `openai`) and `LLM_MODEL` to names their server lists. No download needed.
- **Offline mock**: `LLM_BACKEND=mock npm run dev`.

If they already have a local LLM server running, suggest their own models first. Verify with `npm run smoke` before `npm run dev`. Put per-seat model changes in `config/seats.local.json` (gitignored), not in `config/seats.json`.

## Project map

- `server/engine/`: blackjack rules, hands, rounds. Pure and deterministic; covered by `npm test`.
- `server/agents/`: LLM providers (`providers.ts` picks one by `LLM_BACKEND`), prompts, agent logic.
- `server/config.ts`: loads the seats file and applies `LLM_MODEL`.
- `server/session.ts`, `server/table.ts`, `server/index.ts`: game session, table talk, HTTP/WebSocket server.
- `web/`: React client. `scripts/`: CLI tools (download, router, play, smoke, eval, sim).
- `llm-blackjack-spec.md`: the full design.

## Checks

Run `npm test` and `npm run typecheck` after changes. Neither needs a model server.

## License

The code is public but not open source (see [LICENSE](LICENSE)). Don't add an open-source license or license headers.
