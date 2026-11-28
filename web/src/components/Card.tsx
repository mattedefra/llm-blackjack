import type { Card as CardT } from '../../../server/protocol';

const SUIT: Record<string, string> = { S: '♠', H: '♥', D: '♦', C: '♣' };

/**
 * A playing card. `card === null` is face down; when it turns into a real card the
 * card flips over. `dealDelay` (seconds) staggers the deal-in animation.
 */
export function Card({ card, dealDelay = 0, small = false }: { card: CardT | null; dealDelay?: number; small?: boolean }) {
  const red = card && (card.suit === 'H' || card.suit === 'D');
  return (
    <div className={`card ${small ? 'card-small' : ''}`} style={{ animationDelay: `${dealDelay}s` }}>
      <div className={`card-inner ${card ? '' : 'flipped'}`}>
        <div className={`card-face card-front ${red ? 'red' : 'black'}`}>
          {card && (
            <>
              <div className="corner tl">
                <span>{card.rank}</span>
                <span>{SUIT[card.suit]}</span>
              </div>
              <div className="pip">{SUIT[card.suit]}</div>
              <div className="corner br">
                <span>{card.rank}</span>
                <span>{SUIT[card.suit]}</span>
              </div>
            </>
          )}
        </div>
        <div className="card-face card-back">
          <div className="back-pattern">
            <span>🂠</span>
          </div>
        </div>
      </div>
    </div>
  );
}
