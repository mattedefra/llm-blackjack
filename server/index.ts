// HTTP + WebSocket server for the browser game.
//
//   npm run dev     server on :3017 plus the Vite dev server (hot reload) on :5173
//   npm start       build the web app and serve everything from :3017
//
// Backend: LLM_BACKEND=llamacpp (default, start `npm run llm` first) | ollama | openai | mock

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { WebSocket } from '@fastify/websocket';
import { DEFAULT_RULES } from './engine/rules';
import { jsonlDebugSink } from './agents/debugLog';
import { backendHint, createProvider, defaultBackend } from './agents/providers';
import { DATA_DIR, PROJECT_ROOT, loadSeatsConfig } from './config';
import type { ClientMessage, GameState, ServerMessage } from './protocol';
import { GameSession, checkBackend, lobbyState } from './session';

const PORT = Number(process.env.GAME_PORT ?? 3017);
const backend = defaultBackend();
const provider = createProvider(backend);
const debug = jsonlDebugSink(join(DATA_DIR, 'debug.jsonl'));

const app = Fastify({ logger: { level: 'warn' } });
await app.register(fastifyWebsocket);

const dist = join(PROJECT_ROOT, 'web', 'dist');
if (existsSync(dist)) await app.register(fastifyStatic, { root: dist });

let session: GameSession | null = null;
const clients = new Set<WebSocket>();
let unsubscribe: (() => void) | null = null;

function seatsConfig() {
  const seats = loadSeatsConfig();
  if (backend === 'mock') {
    const kinds = ['basic', 'random', 'never-bust', 'mimic-dealer'];
    let i = 0;
    seats.dealer.model = 'mock:basic';
    for (const s of seats.seats) if (!s.human) s.model = `mock:${kinds[i++ % kinds.length]}`;
  }
  return seats;
}

function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
function broadcast(msg: ServerMessage) {
  for (const ws of clients) send(ws, msg);
}

async function backendStatus(): Promise<GameState['backend']> {
  if (backend === 'mock') return { name: 'mock', ok: true };
  return checkBackend(provider, seatsConfig(), backendHint(backend));
}

async function sendLobby(ws?: WebSocket) {
  const opts = { rules: DEFAULT_RULES, seats: seatsConfig(), provider };
  const msg: ServerMessage = { type: 'state', state: lobbyState(opts, await backendStatus()) };
  if (ws) send(ws, msg);
  else broadcast(msg);
}

async function startGame() {
  unsubscribe?.();
  const status = await backendStatus();
  session = new GameSession({ rules: DEFAULT_RULES, seats: seatsConfig(), provider, debug, actionDelayMs: Number(process.env.ACTION_DELAY_MS ?? 700) }, status);
  unsubscribe = session.subscribe(broadcast);
  void session.run().catch((err) => app.log.error(err));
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
    if (msg.type === 'newGame') {
      unsubscribe?.();
      session = null;
      await sendLobby();
      return;
    }
    const err = session?.handle(msg);
    if (err) socket.send(JSON.stringify({ type: 'event', event: { type: 'chat', entry: { id: -Date.now(), speaker: 'Table', text: err, kind: 'system' } } }));
  });
  socket.on('close', () => clients.delete(socket));
});

app.get('/api/health', async () => ({ ok: true, backend, status: await backendStatus() }));

await app.listen({ port: PORT, host: '127.0.0.1' });
console.log(`LLM Blackjack server on http://127.0.0.1:${PORT} (backend: ${backend})`);
if (existsSync(dist)) console.log(`Open http://127.0.0.1:${PORT} to play.`);
