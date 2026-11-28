import type React from 'react';
import type { HandView, SeatView } from '../../../server/protocol';
import { type Bubble, type Pop, fmt } from '../useGame';
import { Card } from './Card';
import { ChipStack } from './Chips';

export type Expression = 'neutral' | 'happy' | 'sad' | 'thinking' | 'shock';

/** Each character's signature colour, used for nameplate and lobby accents. */
const ACCENTS: Record<string, string> = {
  vince: '#ff6fae',
  dolores: '#3cc8c8',
  kenji: '#3ddc84',
  tiff: '#ffd447',
  marco: '#ff4d5e',
};

export function accentStyle(character: string | null): React.CSSProperties | undefined {
  const c = character ? ACCENTS[character] : undefined;
  return c ? ({ '--accent': c, '--accent-text': c } as React.CSSProperties) : undefined;
}

export function seatExpression(s: SeatView): Expression {
  if (s.thinking) return 'thinking';
  if (s.hands.some((h) => h.result === 'blackjack')) return 'happy';
  if (s.lastNet !== null) {
    if (s.hands.some((h) => h.result === 'bust') && s.lastNet < 0) return 'shock';
    if (s.lastNet > 0) return 'happy';
    if (s.lastNet < 0) return 'sad';
    return 'neutral';
  }
  if (s.hands.some((h) => h.total > 21 && !h.surrendered)) return 'shock';
  return 'neutral';
}

export function Portrait({ character, expression, size, name }: { character: string | null; expression: Expression; size: number; name: string }) {
  if (!character) {
    return (
      <div className="portrait-fallback" style={{ width: size, height: size }}>
        {name.slice(0, 1)}
      </div>
    );
  }
  return (
    <div className={`portrait expr-${expression}`} style={{ width: size, height: size }}>
      {/* All five expressions stay mounted so swapping is instant (no flicker while loading). */}
      {(['neutral', 'happy', 'sad', 'thinking', 'shock'] as const).map((e) => (
        <img key={e} src={`/art/characters/${character}_${e}.png`} alt={e === expression ? `${name} looks ${e}` : ''} className={e === expression ? 'on' : ''} draggable={false} />
      ))}
    </div>
  );
}

const RESULT: Record<string, { text: string; tone: string }> = {
  blackjack: { text: 'BLACKJACK!', tone: 'gold' },
  win: { text: 'WIN', tone: 'win' },
  lose: { text: 'LOSE', tone: 'lose' },
  bust: { text: 'BUST!', tone: 'bust' },
  push: { text: 'PUSH', tone: 'push' },
  surrender: { text: 'FOLDED', tone: 'lose' },
};

function totalLabel(h: HandView, single: boolean): string {
  if (single && h.cards.length === 2 && h.total === 21) return 'BJ';
  return h.soft && h.total <= 21 ? `soft ${h.total}` : String(h.total);
}

export function Hands({ hands, active, handKey, order, inRoundCount }: { hands: HandView[]; active: number | null; handKey: string; order: number; inRoundCount: number }) {
  return (
    <div className="hands">
      {hands.map((h, hi) => {
        const result = h.result ? RESULT[h.result] : h.total > 21 && !h.surrendered ? RESULT.bust : null;
        return (
          <div key={hi} className={`hand ${active === hi ? 'active' : ''} ${hands.length > 1 ? 'split' : ''}`}>
            {h.cards.length > 0 && <div className={`total ${h.total > 21 ? 'over' : ''}`}>{totalLabel(h, hands.length === 1)}</div>}
            <div className="hand-cards">
              {h.cards.map((c, i) => (
                <Card key={`${handKey}-${hi}-${i}`} card={c} dealDelay={i < 2 && hi === 0 ? (i * (inRoundCount + 1) + order) * 0.13 : 0} small={hands.length > 2} />
              ))}
            </div>
            {result && <div className={`stamp stamp-${result.tone}`}>{result.text}</div>}
            {h.doubled && <div className="badge-doubled">×2</div>}
          </div>
        );
      })}
    </div>
  );
}

export interface Pos {
  x: number;
  y: number;
}

export function Seat({
  seat,
  portrait,
  spot,
  bubble,
  pops,
  handNumber,
  order,
  inRoundCount,
  side,
}: {
  seat: SeatView;
  portrait: Pos;
  spot: Pos;
  bubble?: Bubble;
  pops: Pop[];
  handNumber: number;
  order: number;
  inRoundCount: number;
  side: 'left' | 'right' | 'center';
}) {
  const expr = seatExpression(seat);
  const empty = !seat.seated;
  return (
    <>
      {/* On the felt: cards and bet */}
      <div className={`spot ${seat.activeHand !== null ? 'spot-active' : ''}`} style={{ left: spot.x, top: spot.y }}>
        {seat.inRound && <Hands hands={seat.hands} active={seat.activeHand} handKey={`${handNumber}-${seat.id}`} order={order} inRoundCount={inRoundCount} />}
        <div className="spot-bet">
          {seat.inRound ? <ChipStack amount={seat.hands.reduce((s, h) => s + h.bet, 0) || seat.bet} /> : <div className="bet-circle" />}
          {seat.insurance > 0 && <div className="insurance-tag">INS ${fmt(seat.insurance)}</div>}
        </div>
      </div>

      {/* Around the rail: the character */}
      <div className={`seat seat-${side} ${empty ? 'seat-empty' : ''} ${seat.isHuman ? 'seat-human' : ''}`} style={{ left: portrait.x, top: portrait.y, ...accentStyle(seat.isHuman ? null : seat.character) }}>
        {seat.isHuman ? (
          <div className="you-badge">
            <div className="you-star">★</div>
            <div className="you-label">YOU</div>
          </div>
        ) : empty ? (
          <div className="empty-chair">💺</div>
        ) : (
          <Portrait character={seat.character} expression={expr} size={176} name={seat.name} />
        )}
        <div className="nameplate">
          <div className="np-name">{seat.isHuman ? 'You' : seat.name}</div>
          {seat.model && <div className="np-model">{seat.model}</div>}
          <div className="np-chips">{empty ? 'left the table' : `$${fmt(seat.chips)}`}</div>
        </div>
        {seat.thinking && (
          <div className="thinking-dots">
            <span />
            <span />
            <span />
          </div>
        )}
        {bubble && (
          <div key={bubble.id} className={`bubble bubble-${side}`}>
            {bubble.text}
          </div>
        )}
        {pops.map((p) => (
          <div key={p.id} className={`pop pop-${p.tone}`}>
            {p.text}
          </div>
        ))}
      </div>
    </>
  );
}
