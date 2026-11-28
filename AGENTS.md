# AGENTS.md

Notes for coding agents working in this repository.

## Helping someone set up or run the game

Follow [SETUP.md](SETUP.md). The default path needs no configuration: `npm install && npm run dev`. The server finds a running local model server (Ollama, LM Studio, llama.cpp, vLLM, Jan, …), auto-picks models for the seats, and falls back to mock bots if nothing answers. Models are chosen, tested and saved in the browser lobby.

- Check what's running before suggesting anything: `npm run smoke` uses the same detection and tests the seated models.
- **Never start the bundled-model download** (`npm run models:download`, ~23 GB) without a clear yes. If they already run a model server, use that.
- Prefer the lobby (or `config/seats.local.json`, gitignored) over editing `config/seats.json`. Use `LLM_BACKEND` / `LLM_URL` / `LLM_MODEL` only to pin things for scripts, remote servers or hosted APIs; they turn off detection and auto-pick.
- If a model fails its lobby test (timeouts, bad answers), suggest a different model rather than changing the prompts.

## Project map

- `server/engine/`: blackjack rules, hands, rounds. Pure and deterministic; covered by `npm test`.
- `server/agents/`: LLM providers (`providers.ts` picks one by `LLM_BACKEND` or detection; `detect.ts` probes local ports and ranks models; `modelTest.ts` is the lobby's test decision), prompts, agent logic.
- `server/config.ts`: loads the seats file and applies `LLM_MODEL`. `server/seating.ts`: lobby picks, auto-fill for missing models, saving `seats.local.json`.
- `server/session.ts`, `server/table.ts`, `server/index.ts`: game session, table talk, HTTP/WebSocket server.
- `web/`: React client. `scripts/`: CLI tools (download, router, play, smoke, eval, sim).
- `llm-blackjack-spec.md`: the full design.

## Checks

Run `npm test` and `npm run typecheck` after changes. Neither needs a model server.

## License

The code is public but not open source (see [LICENSE](LICENSE)). Don't add an open-source license or license headers.
