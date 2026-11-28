import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenAICompatibleProvider } from '../server/agents/openai';
import { buildPresetsIni, type ModelRegistry } from '../server/models';

type Handler = (body: Record<string, unknown>, res: ServerResponse) => void;
let handler: Handler = () => {};
let lastBody: Record<string, unknown> = {};
let server: Server;
let baseUrl = '';

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/v1/models') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'b-model' }, { id: 'a-model' }] }));
      return;
    }
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      lastBody = JSON.parse(raw || '{}');
      handler(lastBody, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const reply = (content: string) => (_: unknown, res: ServerResponse) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
};

const req = { model: 'a-model', system: 'sys', user: 'usr', schema: { type: 'object' }, timeoutMs: 2000 };

describe('OpenAI-compatible provider', () => {
  it('lists models', async () => {
    expect(await new OpenAICompatibleProvider({ baseUrl }).listModels()).toEqual(['a-model', 'b-model']);
  });

  it('sends the schema as a strict json_schema response_format and parses the answer', async () => {
    handler = reply('{"action":"hit","say":null}');
    const res = await new OpenAICompatibleProvider({ baseUrl }).decide(req);
    expect(res.parsed).toEqual({ action: 'hit', say: null });
    expect(lastBody).toMatchObject({
      model: 'a-model',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'usr' },
      ],
      stream: false,
      response_format: { type: 'json_schema', json_schema: { strict: true, schema: { type: 'object' } } },
    });
  });

  it('reports server errors without throwing', async () => {
    handler = (_, res) => {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { message: 'model not found' } }));
    };
    const res = await new OpenAICompatibleProvider({ baseUrl }).decide(req);
    expect(res.parsed).toBeNull();
    expect(res.error).toMatch(/model not found/);
  });

  it('times out', async () => {
    handler = () => {}; // never answers
    const res = await new OpenAICompatibleProvider({ baseUrl }).decide({ ...req, timeoutMs: 50 });
    expect(res.error).toMatch(/timed out after 50 ms/);
  });

  it('reports an unreachable server', async () => {
    const res = await new OpenAICompatibleProvider({ baseUrl: 'http://127.0.0.1:9/v1' }).decide(req);
    expect(res.error).toMatch(/cannot reach/);
  });
});

describe('llama.cpp router presets', () => {
  it('writes global defaults and one section per model', () => {
    const reg: ModelRegistry = {
      server: { host: '127.0.0.1', port: 8089, modelsMax: 4, memoryMarginMiB: 0, defaults: { 'ctx-size': 8192, reasoning: 'off' } },
      models: [{ id: 'tiny', lab: 'X', repo: 'x/y', file: 'tiny.gguf', gb: 1, args: { temp: 0.5 } }],
    };
    const ini = buildPresetsIni(reg, reg.models);
    expect(ini).toContain('[*]\nctx-size = 8192\nreasoning = off');
    expect(ini).toMatch(/\[tiny\]\nmodel = .*models\/tiny\.gguf\ntemp = 0\.5/);
  });
});
