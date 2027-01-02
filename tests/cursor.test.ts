import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CURSOR_DESCRIPTOR,
  createConnectorRegistry,
  createCursorConnector,
  createExecutionManager,
  decodeCursorFrame,
  type Activation,
  type Binding,
  type Invocation,
  type UsagePolicy,
  type UseContext,
} from '../src/index.ts';

function makeMockAgent(scriptBody: string): { dir: string; exe: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ic-cursor-test-'));
  const exe = join(dir, 'mock-agent');
  writeFileSync(exe, `#!/usr/bin/env node\n${scriptBody}\n`, 'utf8');
  chmodSync(exe, 0o755);
  return { dir, exe };
}

function makeFixture(activationId: string, executionId: string, prompt = 'Reply with ping.') {
  const binding: Binding = {
    schemaVersion: 'execution-binding/v1',
    id: `bind-${executionId}`,
    consumerRef: 'pet-connect',
    connectorId: 'cursor',
    activationId,
    engineId: 'cursor-agent',
    modelId: null,
    accountRef: null,
    profileRef: 'user-native',
    workspaceRef: null,
    sessionRef: null,
    fingerprint: 'fp-cursor-test',
  };
  const use: UseContext = {
    trigger: 'user',
    execution: 'interactive',
    authentication: 'native',
    billing: 'subscription',
    integration: 'personal',
    distribution: 'private',
    purpose: 'agent-task',
  };
  const policy: UsagePolicy = {
    schemaVersion: 'usage-policy/v1',
    id: 'pol-cursor-test',
    bindingFingerprint: binding.fingerprint,
    context: use,
    decision: 'allowed',
    source: 'https://example.invalid/host-test',
    reviewedAt: '2026-12-18T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
    conditions: [],
  };
  const activation: Activation = {
    schemaVersion: 'activation/v1',
    id: activationId,
    connectorId: 'cursor',
    kind: 'spawn',
    transport: 'stdio',
    protocol: 'cursor-stream-json',
    ownership: 'owned',
    lifecycle: 'one-shot',
  };
  const invocation: Invocation = {
    schemaVersion: 'invocation/v1',
    id: executionId,
    binding,
    prompt,
    contextRefs: [],
    requiredCapabilities: ['input.text', 'output.text', 'execution.streaming'],
    use,
  };
  return { binding, use, policy, activation, invocation };
}

test('decodeCursorFrame reads the observed Cursor Agent stream-json schema', () => {
  const init = decodeCursorFrame({
    type: 'system',
    subtype: 'init',
    session_id: '5a60756f-2cd7-456d-b298-b199119a759e',
    model: 'Auto',
  });
  assert.equal(init.kind, 'init');
  assert.equal(init.sessionId, '5a60756f-2cd7-456d-b298-b199119a759e');

  const thinking = decodeCursorFrame({
    type: 'thinking',
    subtype: 'delta',
    text: 'The',
    session_id: '5a60756f-2cd7-456d-b298-b199119a759e',
  });
  assert.equal(thinking.kind, 'thinking_delta');
  assert.equal(thinking.text, 'The');

  const assistant = decodeCursorFrame({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'pong' }] },
    session_id: '5a60756f-2cd7-456d-b298-b199119a759e',
  });
  assert.equal(assistant.kind, 'assistant');
  assert.equal(assistant.text, 'pong');

  const result = decodeCursorFrame({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'pong',
    session_id: '5a60756f-2cd7-456d-b298-b199119a759e',
    usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 4 },
  });
  assert.equal(result.kind, 'result');
  assert.equal(result.usage.inputTokens, 10);
  assert.equal(result.usage.cachedInputTokens, 4);
  assert.throws(() => decodeCursorFrame({ bad: true }));
});

test('createCursorConnector streams text_delta and completes through ExecutionManager', async () => {
  const mock = makeMockAgent(`
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { input += c; });
    process.stdin.on('end', () => {
      if (!input.includes('ping')) process.exit(2);
      const sid = 'sess-cursor-1';
      process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: sid, model: 'Auto' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'user', session_id: sid }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ping' }] }, session_id: sid }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ping', session_id: sid, usage: { inputTokens: 8, outputTokens: 1, cacheReadTokens: 0 } }) + '\\n');
    });
  `);
  const connector = createCursorConnector({
    activationId: 'cursor-act-1',
    executable: mock.exe,
    cwd: mock.dir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  });
  try {
    const registry = createConnectorRegistry();
    registry.register(connector);
    assert.deepEqual(registry.get('cursor')?.descriptor, CURSOR_DESCRIPTOR);

    const { policy, activation, invocation } = makeFixture('cursor-act-1', 'exec-cursor-1');
    const manager = createExecutionManager(registry, async () => policy);
    const ac = new AbortController();
    const startReceipt = await manager.start(invocation, activation, ac.signal);
    assert.equal(startReceipt.state, 'running');

    const events = [];
    for await (const ev of manager.stream('exec-cursor-1', ac.signal)) {
      events.push(ev);
    }
    const text = events.filter((e) => e.kind === 'text_delta').map((e) => e.text).join('');
    assert.equal(text, 'ping');
    const done = manager.status('exec-cursor-1');
    assert.equal(done.state, 'completed');
    assert.equal(done.generationResult?.usage.inputTokens, 8);
    await connector.ports.activation.release('cursor-act-1');
  } finally {
    await connector.dispose();
    rmSync(mock.dir, { recursive: true, force: true });
  }
});

test('createCursorConnector fails closed on an error result', async () => {
  const mock = makeMockAgent(`
    process.stdin.resume();
    process.stdin.on('end', () => {
      process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-err', model: 'Auto' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'boom', session_id: 'sess-err' }) + '\\n');
    });
  `);
  const connector = createCursorConnector({
    activationId: 'cursor-act-err',
    executable: mock.exe,
    cwd: mock.dir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  });
  try {
    const registry = createConnectorRegistry();
    registry.register(connector);
    const { policy, activation, invocation } = makeFixture('cursor-act-err', 'exec-cursor-err');
    const manager = createExecutionManager(registry, async () => policy);
    const ac = new AbortController();
    await manager.start(invocation, activation, ac.signal);
    await manager.pump('exec-cursor-err', ac.signal);
    assert.equal(manager.status('exec-cursor-err').state, 'failed');
    await connector.ports.activation.release('cursor-act-err');
  } finally {
    await connector.dispose();
    rmSync(mock.dir, { recursive: true, force: true });
  }
});

async function runMock(body: string, extra: { turnTimeoutMs?: number; conversationId?: string } = {}) {
  const mock = makeMockAgent(`
    const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    const say = (text, more = {}) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, ...more });
    process.stdin.resume();
    process.stdin.on('end', () => { ${body} });
  `);
  const connector = createCursorConnector({
    activationId: 'cursor-act-x', executable: mock.exe, cwd: mock.dir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, graceMs: 500, ...extra,
  });
  try {
    const registry = createConnectorRegistry();
    registry.register(connector);
    const { policy, activation, invocation } = makeFixture('cursor-act-x', 'exec-cursor-x');
    const manager = createExecutionManager(registry, async () => policy);
    const ac = new AbortController();
    await manager.start(invocation, activation, ac.signal);
    let text = '';
    for await (const ev of manager.stream('exec-cursor-x', ac.signal)) {
      if (ev.kind === 'text_delta') text += ev.text;
    }
    return { text, state: manager.status('exec-cursor-x').state };
  } finally {
    await connector.dispose();
    rmSync(mock.dir, { recursive: true, force: true });
  }
}

test('createCursorConnector keeps streaming across tool calls without duplicating text', async () => {
  const res = await runMock(`
    say('Je ', { timestamp_ms: 1 }); say('regarde', { timestamp_ms: 2 });
    say('Je regarde', { timestamp_ms: 3, model_call_id: 'm1' });
    out({ type: 'tool_call', subtype: 'started', tool_call: {} });
    out({ type: 'tool_call', subtype: 'completed', tool_call: { big: 'x'.repeat(400000) } });
    out({ type: 'retry', subtype: 'starting' });
    say('4217', { timestamp_ms: 4 }); say('4217');
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Je regarde4217' });
  `);
  assert.deepEqual(res, { text: 'Je regarde\n\n4217', state: 'completed' });
});

test('createCursorConnector resumes a session in read-only mode', async () => {
  const res = await runMock(`
    const a = process.argv.slice(2).join(' ');
    const ok = a.includes('--resume sess-1') && a.includes('--mode ask') && !a.includes('--force');
    out({ type: 'result', subtype: ok ? 'success' : 'error', is_error: !ok, result: 'ok' });
  `, { conversationId: 'sess-1' });
  assert.deepEqual(res, { text: 'ok', state: 'completed' });
});

test('createCursorConnector fails a turn that exceeds turnTimeoutMs', async () => {
  const res = await runMock('setTimeout(() => {}, 10000);', { turnTimeoutMs: 300 });
  assert.equal(res.state, 'failed');
});
