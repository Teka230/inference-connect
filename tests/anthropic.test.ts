import assert from 'node:assert/strict';
import test from 'node:test';
import { listAnthropicModels, streamAnthropicChat } from '../src/anthropic.ts';

test('listAnthropicModels sends x-api-key and anthropic-version headers', async () => {
  let headers: Record<string, string> = {};
  const models = await listAnthropicModels({
    apiKey: 'sk-ant-test',
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      headers = (init?.headers as Record<string, string>) ?? {};
      return { ok: true, json: async () => ({ data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' }] }) } as Response;
    }) as typeof fetch,
  });
  assert.equal(headers['x-api-key'], 'sk-ant-test');
  assert.equal(headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(models, [{ id: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5' }]);
});

test('streamAnthropicChat parses content_block_delta SSE events', async () => {
  const deltas: string[] = [];
  const sse = [
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Salut "}}',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude !"}}',
    'data: {"type":"message_stop"}',
  ].join('\n');
  const res = await streamAnthropicChat({
    apiKey: 'sk-ant-test',
    model: 'claude-sonnet-4-5',
    messages: [{ role: 'user', content: 'Hello' }],
    onDelta: (d) => deltas.push(d),
    fetchImpl: (async () => ({ ok: true, body: null, text: async () => sse } as unknown as Response)) as typeof fetch,
  });
  assert.deepEqual(deltas, ['Salut ', 'Claude !']);
  assert.equal(res.text, 'Salut Claude !');
});
