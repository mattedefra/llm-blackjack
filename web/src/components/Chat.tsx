import { useEffect, useRef, useState } from 'react';
import type { ChatEntry, ClientMessage } from '../../../server/protocol';
import { typingText } from '../typing';

const NAME_COLORS = ['#ff7eb6', '#7ee0ff', '#ffd166', '#9bffb0', '#c7a6ff', '#ffab6e'];

export function Chat({
  chat,
  typing,
  send,
  canTalk,
  names,
}: {
  chat: ChatEntry[];
  typing: string[];
  send: (m: ClientMessage) => void;
  canTalk: boolean;
  names: string[];
}) {
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' });
  }, [chat.length]);

  const color = (name: string) => NAME_COLORS[Math.abs(names.indexOf(name)) % NAME_COLORS.length];

  return (
    <aside className="chat">
      <div className="chat-title">Table Talk</div>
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
