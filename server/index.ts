// HTTP + WebSocket server for the browser game.
//
//   npm run dev     server on :3017 plus the Vite dev server (hot reload) on :5173
//   npm start       build the web app and serve everything from :3017
//
// Backend: LLM_BACKEND=llamacpp | ollama | openai | mock. Unset, the server probes the usual
// local ports (Ollama, LM Studio, llama.cpp, vLLM, Jan, ...) and falls back to mock bots.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { WebSocket } from '@fastify/websocket';
import { DEFAULT_RULES } from './engine/rules';
import { jsonlDebugSink } from './agents/debugLog';
import { rankModels } from './agents/detect';
import { testModel } from './agents/modelTest';
import { type ResolvedProvider, backendHint, providerFor, resolveProvider } from './agents/providers';
import { DATA_DIR, PROJECT_ROOT, type SeatsConfig, loadSeatsConfig, useMockModels } from './config';
import type { ClientMessage, GameState, ServerMessage, SetupView } from './protocol';
import { LOCAL_SEATS_PATH, fillMissingModels, saveLocalSeats, seatModels, withModels } from './seating';
import { GameSession, checkBackend, lobbyState } from './session';

const PORT = Number(process.env.GAME_PORT ?? 3017);
let resolved: ResolvedProvider = await resolveProvider();
const debug = jsonlDebugSink(join(DATA_DIR, 'debug.jsonl'));
/** Models picked in the lobby, by seat number (0 = dealer). Cleared when the server changes. */
const picks = new Map<number, string>();

const app = Fastify({ logger: { level: 'warn' } });
await app.register(fastifyWebsocket);

const dist = join(PROJECT_ROOT, 'web', 'dist');
if (existsSync(dist)) await app.register(fastifyStatic, { root: dist });

let session: GameSession | null = null;
const clients = new Set<WebSocket>();
let unsubscribe: (() => void) | null = null;

interface TableSetup {
  seats: SeatsConfig;
  status: GameState['backend'];
  setup: SetupView;
}

/** The seats to play with on the current server: lobby picks, then auto-fill for missing models. */
async function tableSetup(): Promise<TableSetup> {
  const { provider, backend } = resolved;
  const envModel = process.env.LLM_MODEL?.trim() || null;
  let seats = loadSeatsConfig();
  if (!envModel) seats = withModels(seats, picks);
  let models: string[] = [];
  let picked: number[] = [];
  let status: GameState['backend'];
  if (backend === 'mock') {
    seats = useMockModels(seats);
    status = resolved.fallback ? { name: 'mock bots', ok: true, problem: 'No local model server found', hint: backendHint('mock') } : { name: 'mock', ok: true };
  } else {
    try {
      const available = await provider.listModels();
      models = rankModels(available);
      // An explicit LLM_MODEL is respected as is, so a typo shows up as missing instead of being papered over.
      if (!envModel) ({ cfg: seats, picked } = fillMissingModels(seats, available));
    } catch {
      // checkBackend reports the connection problem.
    }
    status = await checkBackend(provider, seats, backendHint(backend));
  }
  const setup: SetupView = {
    auto: resolved.auto,
    fallback: resolved.fallback,
    url: resolved.url,
    servers: resolved.servers.map((s) => ({ label: s.label, url: s.baseUrl, models: s.chat.length })),
    models,
    picked,
    envModel,
    saved: existsSync(LOCAL_SEATS_PATH),
  };
  return { seats, status, setup };
}

function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
function broadcast(msg: ServerMessage) {
  for (const ws of clients) send(ws, msg);
}

async function sendLobby(ws?: WebSocket) {
  const { seats, status, setup } = await tableSetup();
  const state = lobbyState({ rules: DEFAULT_RULES, seats, provider: resolved.provider }, status);
  const msg: ServerMessage = { type: 'state', state: { ...state, setup } };
  if (ws) send(ws, msg);
  else broadcast(msg);
}

async function startGame() {
  unsubscribe?.();
  session?.stop();
  const { seats, status } = await tableSetup();
  const env = (name: string) => (process.env[name] ? Number(process.env[name]) : undefined);
  session = new GameSession(
    { rules: DEFAULT_RULES, seats, provider: resolved.provider, debug, actionDelayMs: env('ACTION_DELAY_MS'), dealerStepMs: env('DEALER_STEP_MS') },
    status,
  );
  unsubscribe = session.subscribe(broadcast);
  void session.run().catch((err) => app.log.error(err));
}

/** Lobby-only messages. Returns true if handled. */
async function handleSetup(msg: ClientMessage): Promise<boolean> {
  switch (msg.type) {
    case 'setModel':
      if (typeof msg.model === 'string' && msg.model && Number.isInteger(msg.seatNo)) picks.set(msg.seatNo, msg.model);
      await sendLobby();
      return true;
    case 'testModel': {
      const { seats } = await tableSetup();
      const model = seatModels(seats).get(msg.seatNo);
      if (!model) return true;
      broadcast({ type: 'event', event: { type: 'modelTest', result: { seatNo: msg.seatNo, model, pending: true } } });
      const r = await testModel(resolved.provider, model, { think: seats.defaults?.think });
      broadcast({ type: 'event', event: { type: 'modelTest', result: { seatNo: msg.seatNo, model, ok: r.ok, ms: r.ms, slow: r.slow, detail: r.detail } } });
      return true;
    }
    case 'saveSeats': {
      const { seats } = await tableSetup();
      if (resolved.backend === 'mock') return true;
      const path = saveLocalSeats(seatModels(seats));
      broadcast({ type: 'event', event: { type: 'saved', path: 'config/seats.local.json' } });
      app.log.info(`saved ${path}`);
      await sendLobby();
      return true;
    }
    case 'rescan':
      resolved = await resolveProvider();
      picks.clear();
      await sendLobby();
      return true;
    case 'useServer': {
      const server = resolved.servers.find((s) => s.baseUrl === msg.url);
      if (server) {
        resolved = { ...resolved, ...providerFor(server), url: server.baseUrl, fallback: false };
        picks.clear();
      }
      await sendLobby();
      return true;
    }
    default:
      return false;
  }
}

app.get('/ws', { websocket: true }, (socket) => {
  clients.add(socket);
  if (session) send(socket, { type: 'state', state: session.state() });
  else void sendLobby(socket);

  socket.on('message', async (raw: Buffer) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      return;
    }
    if (msg.type === 'start') {
      if (!session || session.status === 'ended') await startGame();
      return;
    }
    if (!session && (await handleSetup(msg))) return;
    if (msg.type === 'newGame') {
      unsubscribe?.();
      session?.stop();
      session = null;
      await sendLobby();
      return;
    }
    const err = session?.handle(msg);
    if (err) socket.send(JSON.stringify({ type: 'event', event: { type: 'chat', entry: { id: -Date.now(), speaker: 'Table', text: err, kind: 'system' } } }));
  });
  socket.on('close', () => clients.delete(socket));
});

app.get('/api/health', async () => ({ ok: true, backend: resolved.backend, status: (await tableSetup()).status }));

await app.listen({ port: PORT, host: '127.0.0.1' });
const found = resolved.auto ? (resolved.fallback ? 'no model server found, mock bots' : `found ${resolved.provider.name} at ${resolved.url}`) : resolved.backend;
console.log(`LLM Blackjack server on http://127.0.0.1:${PORT} (backend: ${found})`);
if (existsSync(dist)) console.log(`Open http://127.0.0.1:${PORT} to play.`);
