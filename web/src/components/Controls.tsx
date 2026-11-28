import { useEffect, useState } from 'react';
import type { Action, ClientMessage, GameState } from '../../../server/protocol';
import { fmt } from '../useGame';
import { Chip } from './Chips';

const ACTIONS: { action: Action; label: string; key: string }[] = [
  { action: 'hit', label: 'Hit', key: 'H' },
  { action: 'stand', label: 'Stand', key: 'S' },
  { action: 'double', label: 'Double', key: 'D' },
  { action: 'split', label: 'Split', key: 'P' },
  { action: 'surrender', label: 'Surrender', key: 'R' },
];

/** The human's controls: chips + Deal between hands, action buttons on their turn. */
export function Controls({ state, send }: { state: GameState; send: (m: ClientMessage) => void }) {
  const p = state.prompt;
  const me = state.seats.find((s) => s.id === state.humanSeatId);
  const [bet, setBet] = useState(0);

  // Start each betting round from the last bet.
  const betPrompt = p?.type === 'bet' ? p : null;
  useEffect(() => {
    if (betPrompt) setBet(Math.min(betPrompt.lastBet, betPrompt.max));
  }, [betPrompt?.lastBet, betPrompt?.max, state.handNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT') return;
      const k = e.key.toUpperCase();
      // A focused button (e.g. Rules) already acts on Enter; don't also deal.
      if (k === 'ENTER' && tag === 'BUTTON') return;
      if (p?.type === 'play') {
        const a = ACTIONS.find((x) => x.key === k);
        if (a && p.legal.includes(a.action)) send({ type: 'action', action: a.action });
      } else if (p?.type === 'insurance') {
        if (k === 'Y') send({ type: 'insurance', take: true });
        if (k === 'N') send({ type: 'insurance', take: false });
      } else if (p?.type === 'bet' && k === 'ENTER' && bet >= p.min) {
        send({ type: 'deal', bet });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p, bet, send]);

  if (!me) return null;

  if (p?.type === 'bet') {
    const add = (v: number) => setBet((b) => Math.min(b + v, p.max));
    const valid = bet >= p.min && bet <= p.max && bet % p.increment === 0;
    return (
      <div className="controls">
        <div className="bet-row">
          {[5, 25, 100, 500].map((v) => (
            <Chip key={v} value={v} size={62} onClick={() => add(v)} disabled={bet + v > p.max} />
          ))}
          <div className="bet-display">
            <div className="bet-label">BET</div>
            <div className="bet-amount">${fmt(bet)}</div>
          </div>
        </div>
        <div className="btn-row">
          <button className="btn btn-ghost" onClick={() => setBet(0)} disabled={bet === 0}>
            Clear
          </button>
          <button className="btn btn-ghost" onClick={() => setBet(Math.min(p.lastBet, p.max))}>
            Rebet ${fmt(Math.min(p.lastBet, p.max))}
          </button>
          <button className="btn btn-deal" onClick={() => send({ type: 'deal', bet })} disabled={!valid}>
            DEAL <kbd>⏎</kbd>
          </button>
          <button className="btn btn-cashout" onClick={() => send({ type: 'cashout' })}>
            Cash out
          </button>
        </div>
        <div className="controls-hint">
          Table ${p.min}–${fmt(Math.min(state.rules.maxBet, p.max))} · you have ${fmt(p.chips)}
        </div>
      </div>
    );
  }

  if (p?.type === 'insurance') {
    return (
      <div className="controls controls-insurance">
        <div className="controls-title">Dealer shows an Ace!</div>
        <div className="controls-sub">Insurance costs ${fmt(p.cost)} and pays 2 to 1 if the dealer has blackjack.</div>
        <div className="btn-row">
          <button className="btn btn-yes" onClick={() => send({ type: 'insurance', take: true })}>
            Insure <kbd>Y</kbd>
          </button>
          <button className="btn btn-no" onClick={() => send({ type: 'insurance', take: false })}>
            No thanks <kbd>N</kbd>
          </button>
        </div>
      </div>
    );
  }

  if (p?.type === 'play') {
    const hands = me.hands.length;
    return (
      <div className="controls">
        <div className="controls-title">Your move{hands > 1 ? ` · hand ${p.handIndex + 1} of ${hands}` : ''}</div>
        <div className="btn-row actions">
          {ACTIONS.map((a) => (
            <button key={a.action} className={`btn btn-action btn-${a.action}`} disabled={!p.legal.includes(a.action)} onClick={() => send({ type: 'action', action: a.action })}>
              {a.label} <kbd>{a.key}</kbd>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // Waiting on someone else.
  const thinker = state.seats.find((s) => s.thinking);
  return (
    <div className="controls controls-waiting">
      <div className="controls-title">{thinker ? `${thinker.name} is thinking…` : state.status === 'playing' ? 'Cards in the air…' : '…'}</div>
      {thinker?.model && <div className="controls-sub">{thinker.model} is pondering its options</div>}
    </div>
  );
}
