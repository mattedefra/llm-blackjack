// WebSocket connection to the game server: keeps the latest GameState, collects
// transient events (bubbles, action pops, results) and sends player messages.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientMessage, GameEvent, GameState, ModelTestView, ServerMessage } from '../../server/protocol';

export interface Bubble {
  id: number;
  text: string;
  until: number;
}

export interface Pop {
  id: number;
  seatId: string;
  text: string;
  tone: 'action' | 'win' | 'lose' | 'push' | 'blunder';
  until: number;
}

export interface Toast {
  id: number;
  text: string;
  until: number;
}

export type ModelTest = ModelTestView | { seatNo: number; model: string; pending: true };

let nextId = 1;

const ACTION_LABEL: Record<string, string> = {
  hit: 'HIT!',
  stand: 'STAND',
  double: 'DOUBLE!!',
  split: 'SPLIT!',
  surrender: 'I GIVE UP',
};

export function useGame() {
  const [state, setState] = useState<GameState | null>(null);
  const [connected, setConnected] = useState(false);
  const [bubbles, setBubbles] = useState<Record<string, Bubble>>({});
  const [pops, setPops] = useState<Pop[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  /** Latest lobby model test by seat number. */
  const [tests, setTests] = useState<Record<number, ModelTest>>({});
  const ws = useRef<WebSocket | null>(null);

  const onEvent = useCallback((e: GameEvent) => {
    const now = Date.now();
    switch (e.type) {
      case 'chat': {
        const key = e.entry.kind === 'dealer' ? 'dealer' : e.entry.seatId;
        if (e.entry.kind === 'system') {
          setToasts((t) => [...t.slice(-3), { id: nextId++, text: e.entry.text, until: now + 4000 }]);
        } else if (key) {
          const ms = Math.min(9000, Math.max(3500, e.entry.text.length * 70));
          setBubbles((b) => ({ ...b, [key]: { id: nextId++, text: e.entry.text, until: now + ms } }));
        }
        break;
      }
      case 'decision': {
        if (e.kind === 'bet') break;
        const text = e.kind === 'insurance' ? (e.value ? 'INSURANCE!' : 'no insurance') : ACTION_LABEL[String(e.value)] ?? String(e.value);
        setPops((p) => [...p, { id: nextId++, seatId: e.seatId, text, tone: 'action', until: now + 1400 }]);
        if (e.blunder) setPops((p) => [...p, { id: nextId++, seatId: e.seatId, text: 'BRAIN FREEZE', tone: 'blunder', until: now + 2200 }]);
        break;
      }
      case 'roundEnd':
        setPops((p) => [
          ...p,
          ...e.nets.map((n) => ({
            id: nextId++,
            seatId: n.seatId,
            text: n.net > 0 ? `+$${fmt(n.net)}` : n.net < 0 ? `-$${fmt(-n.net)}` : 'PUSH',
            tone: (n.net > 0 ? 'win' : n.net < 0 ? 'lose' : 'push') as Pop['tone'],
            until: now + 2600,
          })),
        ]);
        break;
      case 'modelTest': {
        const r = e.result;
        setTests((t) => ({ ...t, [r.seatNo]: r }));
        break;
      }
      case 'saved':
        setToasts((t) => [...t, { id: nextId++, text: `Saved your table to ${e.path}`, until: now + 4000 }]);
        break;
      case 'shuffle':
        setToasts((t) => [...t, { id: nextId++, text: '🃏 Fresh shoe! The dealer shuffles.', until: now + 3500 }]);
        break;
      default:
        break;
    }
  }, []);

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const sock = new WebSocket(`${proto}://${location.host}/ws`);
      ws.current = sock;
      sock.onopen = () => setConnected(true);
      sock.onclose = () => {
        setConnected(false);
        if (!closed) retry = setTimeout(connect, 1000);
      };
      sock.onmessage = (m) => {
        const msg = JSON.parse(String(m.data)) as ServerMessage;
        if (msg.type === 'state') setState(msg.state);
        else onEvent(msg.event);
      };
    };
    // Deferred one tick: React StrictMode mounts effects twice in dev, and opening then
    // instantly aborting a socket stalls the dev proxy's handshake for a few seconds.
    retry = setTimeout(connect, 0);
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      ws.current?.close();
    };
  }, [onEvent]);

  // Expire bubbles, pops and toasts.
  useEffect(() => {
    const t = setInterval(() => {
      const now = Date.now();
      setBubbles((b) => {
        const live = Object.entries(b).filter(([, v]) => v.until > now);
        return live.length === Object.keys(b).length ? b : Object.fromEntries(live);
      });
      setPops((p) => (p.some((x) => x.until <= now) ? p.filter((x) => x.until > now) : p));
      setToasts((p) => (p.some((x) => x.until <= now) ? p.filter((x) => x.until > now) : p));
    }, 250);
    return () => clearInterval(t);
  }, []);

  const send = useCallback((msg: ClientMessage) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(msg));
  }, []);

  return { state, connected, bubbles, pops, toasts, tests, send };
}

export function fmt(n: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
}
