import { useEffect, useState } from 'react';
import type { ClientMessage, GameState, SeatView } from '../../server/protocol';
import { Card } from './components/Card';
import { Chat } from './components/Chat';
import { Controls } from './components/Controls';
import { type Expression, Portrait, type Pos, Seat, accentStyle } from './components/Seat';
import { type ModelTest, fmt, useGame } from './useGame';

const STAGE_W = 1920;
const STAGE_H = 1040;
const CX = 760; // centre of the table
const FELT_TOP = 168;

/** Seat 1 ("first base") sits at the dealer's left, which is the viewer's right. */
function seatLayout(n: number): { portrait: Pos; spot: Pos; side: 'left' | 'right' | 'center' }[] {
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const a = ((21 + t * 138) * Math.PI) / 180;
    const cos = Math.cos(a);
    return {
      portrait: { x: CX + 690 * cos, y: FELT_TOP + 530 * Math.sin(a) },
      spot: { x: CX + 470 * cos, y: FELT_TOP + 370 * Math.sin(a) },
      side: cos > 0.25 ? 'right' : cos < -0.25 ? 'left' : 'center',
    };
  });
}

function useStageScale() {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const root = document.documentElement;
    const fit = () => setScale(Math.min(root.clientWidth / STAGE_W, root.clientHeight / STAGE_H));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(root);
    return () => ro.disconnect();
  }, []);
  return scale;
}

function dealerExpression(state: GameState): Expression {
  if (state.dealer.total !== null && state.dealer.total > 21) return 'shock';
  const nets = state.seats.map((s) => s.lastNet).filter((n): n is number => n !== null);
  if (nets.length && state.status !== 'playing') {
    const sum = nets.reduce((a, b) => a + b, 0);
    return sum < 0 ? 'happy' : sum > 0 ? 'sad' : 'neutral';
  }
  return 'neutral';
}

export default function App() {
  const { state, connected, bubbles, pops, toasts, tests, send } = useGame();
  const scale = useStageScale();

  if (!state) {
    return (
      <div className="connecting">
        <div className="logo">LLM BLACKJACK</div>
        <div>{connected ? 'Loading the table…' : 'Looking for the game server… (npm run dev)'}</div>
      </div>
    );
  }

  const seats = [...state.seats].sort((a, b) => a.seatNo - b.seatNo);
  const layout = seatLayout(seats.length);
  const inRound = seats.filter((s) => s.inRound);
  const me = seats.find((s) => s.id === state.humanSeatId);
  const decksLeft = Math.round((state.shoe.remaining / 52) * 2) / 2;
  const depth = state.shoe.total ? 1 - state.shoe.remaining / state.shoe.total : 0;

  return (
    <div className="viewport">
      <div className="stage" style={{ width: STAGE_W, height: STAGE_H, transform: `translate(-50%, -50%) scale(${scale})` }}>
        <div className="wallpaper" />
        <div className="dealer-glow" style={{ left: CX, top: -40 }} />

        {/* Dealer stands behind the table: the felt covers the bottom of the portrait. */}
        <div className="dealer" style={{ left: CX, top: -16 }}>
          <Portrait character={state.dealer.character} expression={dealerExpression(state)} size={210} name={state.dealer.name} />
          {bubbles.dealer && (
            <div key={bubbles.dealer.id} className="bubble bubble-dealer">
              {bubbles.dealer.text}
            </div>
          )}
        </div>
        <div className="dealer-plate" style={{ left: CX + 128, top: 30, ...accentStyle(state.dealer.character) }}>
          <div className="np-name">{state.dealer.name}</div>
          <div className="np-model">dealer · {state.dealer.model}</div>
        </div>

        <div className="rail" style={{ left: CX - 735, top: FELT_TOP - 18 }} />
        <div className="felt" style={{ left: CX - 700, top: FELT_TOP }}>
          <svg className={`felt-text ${inRound.length > 0 ? 'dim' : ''}`} viewBox="0 0 1400 640" width="1400" height="640">
            <defs>
              <path id="arc1" d="M 300 108 Q 700 300 1100 108" />
              <path id="arc2" d="M 380 152 Q 700 320 1020 152" />
            </defs>
            <text className="felt-big">
              <textPath href="#arc1" startOffset="50%" textAnchor="middle">
                BLACKJACK PAYS {state.rules.blackjackPays.toUpperCase()}
              </textPath>
            </text>
            <text className="felt-small">
              <textPath href="#arc2" startOffset="50%" textAnchor="middle">
                {`DEALER ${state.rules.dealerHitsSoft17 ? 'HITS' : 'STANDS ON'} SOFT 17 · INSURANCE PAYS 2 TO 1`}
              </textPath>
            </text>
          </svg>
        </div>

        {/* Shoe and discard tray */}
        <div className="shoe" style={{ left: CX + 235, top: FELT_TOP + 18 }} title={`About ${decksLeft} decks left`}>
          <div className="shoe-body">
            <div className="shoe-card" />
          </div>
          <div className="shoe-meter">
            <div className="shoe-fill" style={{ width: `${(1 - depth) * 100}%` }} />
          </div>
          <div className="shoe-label">{decksLeft} decks</div>
        </div>
        <div className="discard" style={{ left: CX - 225, top: FELT_TOP + 18 }}>
          <div className="discard-stack" style={{ height: 6 + depth * 60 }} />
          <div className="shoe-label">discards</div>
        </div>

        {/* Dealer cards */}
        <div className="dealer-cards" style={{ left: CX, top: FELT_TOP + 26 }}>
          <div className="hand-cards">
            {state.dealer.cards.map((c, i) => (
              <Card key={`${state.handNumber}-d-${i}`} card={c} dealDelay={i < 2 ? (i * (inRound.length + 1) + inRound.length) * 0.13 : 0} />
            ))}
          </div>
          {state.dealer.total !== null && <div className={`total dealer-total ${state.dealer.total > 21 ? 'over' : ''}`}>{state.dealer.total}</div>}
        </div>

        {seats.map((s: SeatView, i) => (
          <Seat
            key={s.id}
            seat={s}
            portrait={layout[i]!.portrait}
            spot={layout[i]!.spot}
            side={layout[i]!.side}
            bubble={bubbles[s.id]}
            pops={pops.filter((p) => p.seatId === s.id)}
            handNumber={state.handNumber}
            order={inRound.findIndex((x) => x.id === s.id)}
            inRoundCount={inRound.length}
          />
        ))}

        {/* HUD */}
        <div className="hud">
          <div className="hud-item">
            <span className="hud-label">HAND</span>
            <span className="hud-value">#{state.handNumber}</span>
          </div>
          {me && (
            <div className="hud-item">
              <span className="hud-label">YOUR CHIPS</span>
              <span className="hud-value gold">${fmt(me.chips)}</span>
            </div>
          )}
          <div className={`hud-status ${connected && state.backend.ok ? 'ok' : 'bad'}`}>
            ● {connected ? state.backend.name : 'reconnecting…'}
          </div>
        </div>

        <div className="toasts">
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {t.text}
            </div>
          ))}
        </div>

        {(state.status === 'betting' || state.status === 'playing') && (
          <div className="controls-wrap" style={{ left: CX }}>
            <Controls state={state} send={send} />
          </div>
        )}

        <Chat chat={state.chat} typing={state.typing ?? []} send={send} canTalk={state.status === 'betting' || state.status === 'playing'} names={seats.map((s) => s.name)} rules={state.rules} />

        {state.status === 'lobby' && <Lobby state={state} tests={tests} send={send} />}
        {state.status === 'ended' && <EndScreen state={state} onAgain={() => send({ type: 'newGame' })} />}
      </div>
    </div>
  );
}

function firstSentence(text: string | null): string {
  if (!text) return '';
  const m = /^.*?[.!?](\s|$)/.exec(text);
  return (m ? m[0] : text).trim();
}

function Lobby({ state, tests, send }: { state: GameState; tests: Record<number, ModelTest>; send: (m: ClientMessage) => void }) {
  const cast = state.seats.filter((s) => !s.isHuman).sort((a, b) => a.seatNo - b.seatNo);
  const card = (seatNo: number, model: string | null) => (
    <ModelPicker seatNo={seatNo} model={model ?? ''} state={state} test={tests[seatNo]} send={send} />
  );
  return (
    <div className="overlay lobby">
      <div className="logo">
        LLM <span>BLACKJACK</span>
      </div>
      <div className="tagline">Tiny AIs. Real casino rules. Questionable decisions.</div>
      <div className="cast">
        <div className="cast-card dealer-card-lobby" style={accentStyle(state.dealer.character)}>
          <Portrait character={state.dealer.character} expression="neutral" size={176} name={state.dealer.name} />
          <div className="cast-name">{state.dealer.name}</div>
          <div className="cast-role">the dealer</div>
          {card(0, state.dealer.model)}
          <div className="cast-persona">{firstSentence(state.dealer.persona)}</div>
        </div>
        {cast.map((s) => (
          <div key={s.id} className="cast-card" style={accentStyle(s.character)}>
            <Portrait character={s.character} expression="happy" size={176} name={s.name} />
            <div className="cast-name">{s.name}</div>
            <div className="cast-role">seat {s.seatNo}</div>
            {card(s.seatNo, s.model)}
            <div className="cast-persona">{firstSentence(s.persona)}</div>
          </div>
        ))}
      </div>
      <ServerStatus state={state} send={send} />
      <button className="btn btn-start" onClick={() => send({ type: 'start' })} disabled={!state.backend.ok}>
        TAKE A SEAT · ${fmt(state.rules.buyIn)} BUY-IN
      </button>
    </div>
  );
}

/** The seat's model: a dropdown of the server's models, an "auto" badge and a test button. */
function ModelPicker({ seatNo, model, state, test, send }: { seatNo: number; model: string; state: GameState; test?: ModelTest; send: (m: ClientMessage) => void }) {
  const setup = state.setup;
  const choices = setup && !setup.envModel ? setup.models : [];
  const auto = setup?.picked.includes(seatNo);
  const current = test && test.model === model ? test : undefined;
  const real = state.backend.name !== 'mock' && state.backend.name !== 'mock bots';
  return (
    <div className="picker">
      {choices.length > 0 ? (
        <select className="cast-model picker-select" value={model} title={model} onChange={(e) => send({ type: 'setModel', seatNo, model: e.target.value })}>
          {!choices.includes(model) && <option value={model}>{model}</option>}
          {choices.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      ) : (
        <div className="cast-model" title={model}>
          {model}
        </div>
      )}
      <div className="picker-row">
        {auto && (
          <span className="picker-auto" title="The configured model isn't on this server, so one was picked for you">
            auto-picked
          </span>
        )}
        {real && state.backend.ok && (
          <button className="picker-test" disabled={current !== undefined && 'pending' in current} onClick={() => send({ type: 'testModel', seatNo })}>
            {current && 'pending' in current ? 'testing…' : 'test'}
          </button>
        )}
      </div>
      {current && !('pending' in current) && <div className={`picker-result ${current.ok ? (current.slow ? 'slow' : 'ok') : 'bad'}`}>{current.ok ? (current.slow ? '⚠ ' : '✓ ') : '✗ '}{current.detail}</div>}
    </div>
  );
}

/** Which server is in use, other servers found, rescan and save. */
function ServerStatus({ state, send }: { state: GameState; send: (m: ClientMessage) => void }) {
  const setup = state.setup;
  const b = state.backend;
  const others = setup?.servers.filter((s) => s.models > 0) ?? [];
  const rescan = (
    <button className="btn btn-ghost" onClick={() => send({ type: 'rescan' })}>
      {setup?.auto ? 'Rescan' : 'Check again'}
    </button>
  );
  if (setup?.fallback) {
    return (
      <div className="backend warn">
        <div>No local model server found, so bots are playing.</div>
        <div className="backend-hint">Start Ollama, LM Studio or `npm run llm` (any OpenAI-compatible server works), then rescan.</div>
        {rescan}
      </div>
    );
  }
  if (!b.ok) {
    return (
      <div className="backend bad">
        <div>✗ {b.problem}</div>
        {b.hint && <div className="backend-hint">{b.hint}</div>}
        {rescan}
      </div>
    );
  }
  const where = setup?.url ? ` at ${setup.url.replace(/^https?:\/\//, '')}` : '';
  return (
    <div className="backend ok">
      <div>
        ✓ {setup?.auto ? 'Found' : 'Using'} {b.name}
        {where}
        {setup && setup.models.length > 0 && ` · ${setup.models.length} chat model${setup.models.length === 1 ? '' : 's'}`}
      </div>
      {setup?.envModel && <div className="backend-hint">LLM_MODEL={setup.envModel} is set, so it plays every seat.</div>}
      <div className="backend-actions">
        {others.length > 1 && (
          <select className="server-select" value={setup?.url ?? ''} onChange={(e) => send({ type: 'useServer', url: e.target.value })}>
            {others.map((s) => (
              <option key={s.url} value={s.url}>
                {s.label} ({s.models})
              </option>
            ))}
          </select>
        )}
        {setup && !setup.envModel && setup.models.length > 0 && (
          <button className="btn btn-ghost" onClick={() => send({ type: 'saveSeats' })} title="Write these models to config/seats.local.json">
            {setup.saved ? 'Save table again' : 'Save this table'}
          </button>
        )}
        {rescan}
      </div>
    </div>
  );
}

function EndScreen({ state, onAgain }: { state: GameState; onAgain: () => void }) {
  const me = state.seats.find((s) => s.id === state.humanSeatId);
  const chips = me?.chips ?? 0;
  const net = chips - state.rules.buyIn;
  const broke = state.endedReason === 'broke';
  return (
    <div className="overlay end">
      <div className={`end-title ${broke ? 'broke' : ''}`}>{broke ? 'BUSTED!' : 'CASHED OUT!'}</div>
      <div className="end-sub">
        {broke ? "You're out of chips. The house thanks you for your generous donation." : `You walk away with $${fmt(chips)}.`}
      </div>
      <div className={`end-net ${net >= 0 ? 'up' : 'down'}`}>{net >= 0 ? `+$${fmt(net)}` : `-$${fmt(-net)}`}</div>
      <div className="end-stats">
        {state.handNumber} hand{state.handNumber === 1 ? '' : 's'} played
      </div>
      <div className="end-cast">
        <div className="end-face" style={accentStyle(state.dealer.character)}>
          <Portrait character={state.dealer.character} expression={net < 0 ? 'happy' : net > 0 ? 'sad' : 'neutral'} size={110} name={state.dealer.name} />
          <div className="end-face-name">{state.dealer.name}</div>
        </div>
        {state.seats
          .filter((s) => !s.isHuman)
          .sort((a, b) => a.seatNo - b.seatNo)
          .map((s) => {
            const up = s.chips - state.rules.buyIn;
            return (
              <div key={s.id} className="end-face" style={accentStyle(s.character)}>
                <Portrait character={s.character} expression={up > 0 ? 'happy' : up < 0 ? 'sad' : 'neutral'} size={110} name={s.name} />
                <div className="end-face-name">{s.name}</div>
                <div className={`end-face-chips ${up >= 0 ? 'up' : 'down'}`}>${fmt(s.chips)}</div>
              </div>
            );
          })}
      </div>
      <button className="btn btn-start" onClick={onAgain}>
        PLAY AGAIN
      </button>
    </div>
  );
}
