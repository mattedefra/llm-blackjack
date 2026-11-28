import { useEffect, useState } from 'react';
import type { GameState, SeatView } from '../../server/protocol';
import { Card } from './components/Card';
import { Chat } from './components/Chat';
import { Controls } from './components/Controls';
import { type Expression, Portrait, type Pos, Seat } from './components/Seat';
import { fmt, useGame } from './useGame';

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
  const { state, connected, bubbles, pops, toasts, send } = useGame();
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

        {/* Dealer stands behind the table: the felt covers the bottom of the portrait. */}
        <div className="dealer" style={{ left: CX, top: -22 }}>
          <Portrait character={state.dealer.character} expression={dealerExpression(state)} size={210} name={state.dealer.name} />
          {bubbles.dealer && (
            <div key={bubbles.dealer.id} className="bubble bubble-dealer">
              {bubbles.dealer.text}
            </div>
          )}
        </div>
        <div className="dealer-plate" style={{ left: CX + 128, top: 30 }}>
          <div className="np-name">{state.dealer.name}</div>
          <div className="np-model">dealer · {state.dealer.model}</div>
        </div>

        <div className="rail" style={{ left: CX - 735, top: FELT_TOP - 18 }} />
        <div className="felt" style={{ left: CX - 700, top: FELT_TOP }}>
          <svg className="felt-text" viewBox="0 0 1400 640" width="1400" height="640">
            <defs>
              <path id="arc1" d="M 300 250 A 430 260 0 0 0 1100 250" />
              <path id="arc2" d="M 380 300 A 360 220 0 0 0 1020 300" />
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
        <div className="discard" style={{ left: CX - 315, top: FELT_TOP + 18 }}>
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

        <Chat chat={state.chat} send={send} canTalk={state.status === 'betting' || state.status === 'playing'} names={seats.map((s) => s.name)} />

        {state.status === 'lobby' && <Lobby state={state} onStart={() => send({ type: 'start' })} onRetry={() => send({ type: 'newGame' })} />}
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

function Lobby({ state, onStart, onRetry }: { state: GameState; onStart: () => void; onRetry: () => void }) {
  const cast = state.seats.filter((s) => !s.isHuman).sort((a, b) => a.seatNo - b.seatNo);
  return (
    <div className="overlay lobby">
      <div className="logo">
        LLM <span>BLACKJACK</span>
      </div>
      <div className="tagline">Tiny AIs. Real casino rules. Questionable decisions.</div>
      <div className="cast">
        <div className="cast-card dealer-card-lobby">
          <Portrait character={state.dealer.character} expression="neutral" size={150} name={state.dealer.name} />
          <div className="cast-name">{state.dealer.name}</div>
          <div className="cast-role">the dealer</div>
          <div className="cast-model">{state.dealer.model}</div>
          <div className="cast-persona">{firstSentence(state.dealer.persona)}</div>
        </div>
        {cast.map((s) => (
          <div key={s.id} className="cast-card">
            <Portrait character={s.character} expression="happy" size={150} name={s.name} />
            <div className="cast-name">{s.name}</div>
            <div className="cast-role">seat {s.seatNo}</div>
            <div className="cast-model">{s.model}</div>
            <div className="cast-persona">{firstSentence(s.persona)}</div>
          </div>
        ))}
      </div>
      {state.backend.ok ? (
        <div className="backend ok">✓ Model server ready ({state.backend.name})</div>
      ) : (
        <div className="backend bad">
          <div>✗ {state.backend.problem}</div>
          {state.backend.hint && <div className="backend-hint">{state.backend.hint}</div>}
          <button className="btn btn-ghost" onClick={onRetry}>
            Check again
          </button>
        </div>
      )}
      <button className="btn btn-start" onClick={onStart} disabled={!state.backend.ok}>
        TAKE A SEAT · ${fmt(state.rules.buyIn)} BUY-IN
      </button>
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
      <div className="end-stats">{state.handNumber} hands played</div>
      <button className="btn btn-start" onClick={onAgain}>
        PLAY AGAIN
      </button>
    </div>
  );
}
