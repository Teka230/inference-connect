import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listOpenAICompatibleModels,
  normalizeOpenAICompatibleBaseUrl,
  streamOpenAICompatibleChat,
} from '../src/openai-compatible.ts';

test('normalizeOpenAICompatibleBaseUrl validates http(s) URLs and strips trailing slashes', () => {
  assert.equal(normalizeOpenAICompatibleBaseUrl('https://api.openai.com/v1///'), 'https://api.openai.com/v1');
  assert.equal(normalizeOpenAICompatibleBaseUrl('http://127.0.0.1:1234/v1'), 'http://127.0.0.1:1234/v1');
  assert.throws(() => normalizeOpenAICompatibleBaseUrl('ftp://bad.example/v1'), /invalid_openai_compatible_base_url/);
});

test('listOpenAICompatibleModels sends Bearer token and parses data array', async () => {
  let capturedUrl = '';
  let capturedAuth = '';
  const models = await listOpenAICompatibleModels({
    baseUrl: 'https://openrouter.ai/api/v1/',
    apiKey: 'sk-test-123',
    fetchImpl: (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedAuth = (init?.headers as Record<string, string>)?.authorization ?? '';
      return {
        ok: true,
        json: async () => ({ data: [{ id: 'gpt-4o-mini', owned_by: 'openai' }] }),
      } as Response;
    }) as typeof fetch,
  });
  assert.equal(capturedUrl, 'https://openrouter.ai/api/v1/models');
  assert.equal(capturedAuth, 'Bearer sk-test-123');
  assert.deepEqual(models, [{ id: 'gpt-4o-mini', ownedBy: 'openai' }]);
});

test('streamOpenAICompatibleChat parses SSE deltas and stops cleanly on [DONE]', async () => {
  const deltas: string[] = [];
  const sse = [
    'data: {"choices":[{"delta":{"content":"Bonjour "}}]}',
    '',
    'data: {"choices":[{"delta":{"content":"le monde"}}]}',
    '',
    'data: [DONE]',
  ].join('\n');
  const result = await streamOpenAICompatibleChat({
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
    messages: [{ role: 'user', content: 'Salut' }],
    onDelta: (d) => deltas.push(d),
    fetchImpl: (async () => ({
      ok: true,
      body: null,
      text: async () => sse,
    } as unknown as Response)) as typeof fetch,
  });
  assert.deepEqual(deltas, ['Bonjour ', 'le monde']);
  assert.equal(result.text, 'Bonjour le monde');
  assert.equal(result.model, 'local-model');
});
