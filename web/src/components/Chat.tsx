import { useEffect, useRef, useState } from 'react';
import type { ChatEntry, ClientMessage, GameState } from '../../../server/protocol';
import { typingText } from '../typing';

const NAME_COLORS = ['#ff7eb6', '#7ee0ff', '#ffd166', '#9bffb0', '#c7a6ff', '#ffab6e'];

export function Chat({
  chat,
  typing,
  send,
  canTalk,
  names,
  rules,
}: {
  chat: ChatEntry[];
  typing: string[];
  send: (m: ClientMessage) => void;
  canTalk: boolean;
  names: string[];
  rules: GameState['rules'];
}) {
  const [text, setText] = useState('');
  const [showRules, setShowRules] = useState(false);

  useEffect(() => {
    if (!showRules) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setShowRules(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showRules]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' });
  }, [chat.length]);

  const color = (name: string) => NAME_COLORS[Math.abs(names.indexOf(name)) % NAME_COLORS.length];

  return (
    <aside className="chat">
      <div className="chat-header">
        <div className="chat-title">{showRules ? 'How to Play' : 'Table Talk'}</div>
        <button
          className={`chat-rules-btn ${showRules ? 'close' : ''}`}
          onClick={() => setShowRules((v) => !v)}
          aria-expanded={showRules}
          aria-label={showRules ? 'Hide the rules' : 'Show the rules'}
          title={showRules ? 'Back to the chat (Esc)' : 'How to play'}
        >
          {showRules ? '✕' : 'Rules'}
        </button>
      </div>
      {showRules && <RulesCard rules={rules} />}
      <div className="chat-list" ref={list}>
        {chat.length === 0 && <div className="chat-empty">The table is quiet… for now. Say a player’s name to get a reply.</div>}
        {chat.map((c) => (
          <div key={c.id} className={`chat-line chat-${c.kind}`}>
            {c.kind === 'system' ? (
              <span className="chat-text">{c.text}</span>
            ) : (
              <>
                <span className="chat-name" style={{ color: c.kind === 'dealer' ? '#ffd447' : c.kind === 'human' ? '#ffffff' : color(c.speaker) }}>
                  {c.kind === 'human' ? 'You' : c.speaker}
                  {c.kind === 'dealer' ? ' (dealer)' : ''}
                </span>
                <span className="chat-text">{c.text}</span>
              </>
            )}
          </div>
        ))}
      </div>
      <div className="chat-typing" aria-live="polite">
        {typing.length > 0 && (
          <>
            {typingText(typing)}
            <span className="typing-dots">
              <span />
              <span />
              <span />
            </span>
          </>
        )}
      </div>
      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          send({ type: 'say', text });
          setText('');
        }}
      >
        <input title="Name someone to get a reply" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder={canTalk ? 'Talk to the table…' : 'Take a seat to chat'} disabled={!canTalk} />
        <button type="submit" disabled={!canTalk || !text.trim()}>
          Say
        </button>
      </form>
    </aside>
  );
}

/** A quick refresher on blackjack, laid over the chat. */
function RulesCard({ rules }: { rules: GameState['rules'] }) {
  return (
    <div className="rules" role="region" aria-label="Rules">
      <section>
        <h3>The goal</h3>
        <p>
          Beat the dealer by getting closer to <b>21</b> without going over. You only play against the dealer, not the other seats.
        </p>
      </section>
      <section>
        <h3>Card values</h3>
        <ul className="rules-values">
          <li>
            <span className="rv">2–10</span> face value
          </li>
          <li>
            <span className="rv">J Q K</span> 10
          </li>
          <li>
            <span className="rv">A</span> 1 or 11
          </li>
        </ul>
        <p className="rules-note">A hand with an Ace counted as 11 is “soft” (soft 17 = A + 6). It can’t bust on the next card.</p>
      </section>
      <section>
        <h3>A round</h3>
        <ol>
          <li>
            Bet ${rules.minBet}–${rules.maxBet.toLocaleString('en-US')} and press <b>Deal</b>.
          </li>
          <li>Everyone gets two cards face up. The dealer shows one and hides one.</li>
          <li>On your turn, pick a move (below) until you stand or bust.</li>
          <li>
            The dealer reveals the hidden card and draws until 17 or more, and {rules.dealerHitsSoft17 ? 'hits' : 'stands on'} soft 17.
          </li>
        </ol>
      </section>
      <section>
        <h3>Your moves</h3>
        <dl className="rules-moves">
          <dt className="mv-hit">Hit</dt>
          <dd>Take another card.</dd>
          <dt className="mv-stand">Stand</dt>
          <dd>Keep what you have.</dd>
          <dt className="mv-double">Double</dt>
          <dd>Double your bet, get exactly one more card. Usually on your first two cards.</dd>
          <dt className="mv-split">Split</dt>
          <dd>Two cards of the same rank? Split them into two hands with a bet each.</dd>
          <dt className="mv-surrender">Surrender</dt>
          <dd>Fold your first two cards and get half your bet back.</dd>
        </dl>
        <p className="rules-note">A button is greyed out when that move isn’t allowed right now.</p>
      </section>
      <section>
        <h3>Payouts</h3>
        <ul className="rules-pay">
          <li>
            <b>Blackjack</b> (Ace + 10-card as your first two) pays <b>{rules.blackjackPays}</b>
          </li>
          <li>
            <b>Win</b> pays 1 to 1
          </li>
          <li>
            <b>Push</b> (a tie): you get your bet back
          </li>
          <li>
            <b>Bust</b> (over 21): you lose, even if the dealer busts later
          </li>
          <li>
            <b>Insurance</b>: when the dealer shows an Ace, a side bet of half your bet that pays 2 to 1 if they have blackjack
          </li>
        </ul>
      </section>
      <p className="rules-keys">
        Keys: <kbd>H</kbd> hit · <kbd>S</kbd> stand · <kbd>D</kbd> double · <kbd>P</kbd> split · <kbd>R</kbd> surrender · <kbd>⏎</kbd> deal
      </p>
    </div>
  );
}
