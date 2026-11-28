import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chatModels, detectServers, paramBillions, pickServer, rankModels } from '../server/agents/detect';
import { validateSeatsConfig, type SeatsConfig } from '../server/config';
import { fillMissingModels, saveLocalSeats, seatModels } from '../server/seating';

describe('model names', () => {
  it('reads parameter counts from common naming schemes', () => {
    expect(paramBillions('qwen3:4b')).toBe(4);
    expect(paramBillions('Llama-3.2-3B-Instruct')).toBe(3);
    expect(paramBillions('lfm3-1.7b')).toBe(1.7);
    expect(paramBillions('gemma4-e4b')).toBe(4);
    expect(paramBillions('qwen3:30b-a3b')).toBe(30);
    expect(paramBillions('llama3.2:latest')).toBeNull();
    expect(paramBillions('mistral')).toBeNull();
  });

  it('drops embedding, reranker and speech models', () => {
    expect(chatModels(['nomic-embed-text', 'bge-reranker-v2', 'whisper-1', 'qwen3:4b', 'text-embedding-3-small'])).toEqual(['qwen3:4b']);
  });

  it('ranks small models first, unsized next, large last', () => {
    expect(rankModels(['llama3.3:70b', 'mistral:latest', 'qwen3:8b', 'gemma3:1b', 'nomic-embed-text'])).toEqual([
      'gemma3:1b',
      'qwen3:8b',
      'mistral:latest',
      'llama3.3:70b',
    ]);
  });
});

describe('seat filling', () => {
  const cfg = (): SeatsConfig =>
    validateSeatsConfig({
      dealer: { name: 'D', model: 'ours-2b', persona: 'p', chattiness: 0.5 },
      seats: [
        { seat: 1, name: 'A', model: 'ours-4b', persona: 'p', chattiness: 0.5 },
        { seat: 2, human: true },
        { seat: 3, name: 'B', model: 'theirs:3b', persona: 'p', chattiness: 0.5 },
        { seat: 4, name: 'C', model: 'ours-1b', persona: 'p', chattiness: 0.5 },
      ],
    });

  it('keeps models the server has and spreads the rest over unused ones, smallest first', () => {
    const { cfg: out, picked } = fillMissingModels(cfg(), ['theirs:3b', 'big:8b', 'tiny:1b', 'nomic-embed-text']);
    expect(Object.fromEntries(seatModels(out))).toEqual({ 0: 'tiny:1b', 1: 'big:8b', 3: 'theirs:3b', 4: 'tiny:1b' });
    expect(picked.sort()).toEqual([0, 1, 4]);
  });

  it('reuses small models before seating a big one', () => {
    const { cfg: out } = fillMissingModels(cfg(), ['theirs:3b', 'huge:30b', 'tiny:1b']);
    expect([...seatModels(out).values()]).not.toContain('huge:30b');
    const { cfg: onlyBig } = fillMissingModels(cfg(), ['huge:30b']);
    expect(onlyBig.dealer.model).toBe('huge:30b');
  });

  it('matches Ollama :latest tags', () => {
    const c = cfg();
    c.seats[0] = { ...c.seats[0]!, model: 'theirs' } as never;
    const { picked } = fillMissingModels(c, ['theirs:latest', 'theirs:3b']);
    expect(picked).not.toContain(1);
  });

  it('leaves the config alone when the server has no chat models', () => {
    const { cfg: out, picked } = fillMissingModels(cfg(), ['nomic-embed-text']);
    expect(picked).toEqual([]);
    expect(out.dealer.model).toBe('ours-2b');
  });

  it('saves models into a copy of the seats file, keeping everything else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seats-'));
    const src = join(dir, 'seats.json');
    writeFileSync(src, JSON.stringify({ _comment: 'keep me', dealer: { name: 'D', model: 'x' }, seats: [{ seat: 1, name: 'A', model: 'y', persona: 'p' }, { seat: 2, human: true }] }));
    const dest = saveLocalSeats(new Map([[0, 'a:1b'], [1, 'b:3b'], [2, 'ignored']]), src, join(dir, 'seats.local.json'));
    const saved = JSON.parse(readFileSync(dest, 'utf8'));
    expect(saved._comment).toBe('keep me');
    expect(saved.dealer.model).toBe('a:1b');
    expect(saved.seats[0]).toEqual({ seat: 1, name: 'A', model: 'b:3b', persona: 'p' });
    expect(saved.seats[1]).toEqual({ seat: 2, human: true });
  });
});

describe('server detection', () => {
  let ollama: Server;
  let openai: Server;
  const url = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

  beforeAll(async () => {
    ollama = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(req.url === '/api/tags' ? JSON.stringify({ models: [{ name: 'qwen3:4b' }, { name: 'nomic-embed-text' }] }) : '{}');
    });
    openai = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'a-1b' }, { id: 'b-3b' }] }));
      else res.writeHead(404).end();
    });
    await Promise.all([ollama, openai].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
  });
  afterAll(() => {
    ollama.close();
    openai.close();
  });

  it('finds servers that answer, skips ones that do not, and picks the one with most chat models', async () => {
    const found = await detectServers(
      [
        { label: 'Ollama', kind: 'ollama', baseUrl: url(ollama) },
        { label: 'Nothing here', kind: 'openai', baseUrl: 'http://127.0.0.1:9/v1' },
        { label: 'LM Studio', kind: 'openai', baseUrl: `${url(openai)}/v1` },
      ],
      500,
    );
    expect(found.map((s) => s.label)).toEqual(['Ollama', 'LM Studio']);
    expect(found[0]!.chat).toEqual(['qwen3:4b']);
    expect(pickServer(found)?.label).toBe('LM Studio');
  });

  it('picks nothing when no server has chat models', () => {
    expect(pickServer([])).toBeNull();
    expect(pickServer([{ label: 'x', kind: 'openai', baseUrl: 'u', models: ['bge-m3'], chat: [] }])).toBeNull();
  });
});
