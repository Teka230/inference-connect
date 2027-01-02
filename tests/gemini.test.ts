import assert from 'node:assert/strict';
import test from 'node:test';
import { listGeminiModels, streamGeminiChat } from '../src/gemini.ts';

test('listGeminiModels strips models/ prefix and passes key query param', async () => {
  let calledUrl = '';
  const models = await listGeminiModels({
    apiKey: 'gem-key-123',
    fetchImpl: (async (url: string) => {
      calledUrl = url;
      return { ok: true, json: async () => ({ models: [{ name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' }] }) } as Response;
    }) as typeof fetch,
  });
  assert.ok(calledUrl.includes('key=gem-key-123'));
  assert.deepEqual(models, [{ id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' }]);
});

test('streamGeminiChat parses SSE candidates text parts', async () => {
  const deltas: string[] = [];
  const sse = [
    'data: {"candidates":[{"content":{"parts":[{"text":"Bonjour "}]}}]}',
    'data: {"candidates":[{"content":{"parts":[{"text":"Gemini !"}]}}]}',
  ].join('\n');
  const res = await streamGeminiChat({
    apiKey: 'gem-key-123',
    model: 'gemini-2.5-flash',
    messages: [{ role: 'user', content: 'Salut' }],
    onDelta: (d) => deltas.push(d),
    fetchImpl: (async () => ({ ok: true, body: null, text: async () => sse } as unknown as Response)) as typeof fetch,
  });
  assert.deepEqual(deltas, ['Bonjour ', 'Gemini !']);
  assert.equal(res.text, 'Bonjour Gemini !');
});
