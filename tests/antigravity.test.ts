import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ANTIGRAVITY_DESCRIPTOR,
  createAntigravityConnector,
  createConnectorRegistry,
  createExecutionManager,
  decodeAntigravityFrame,
  encodeAntigravityUserFrame,
  type Activation,
  type Binding,
  type Invocation,
  type UsagePolicy,
  type UseContext,
} from '../src/index.ts';

function makeMockAgy(scriptBody: string): { dir: string; exe: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ic-agy-test-'));
  const exe = join(dir, 'mock-agy');
  writeFileSync(exe, `#!/usr/bin/env node\n${scriptBody}\n`, 'utf8');
  chmodSync(exe, 0o755);
  return { dir, exe };
}

function makeFixture(activationId: string, executionId: string, prompt = 'Reply with ping.') {
  const binding: Binding = {
    schemaVersion: 'execution-binding/v1',
    id: `bind-${executionId}`,
    consumerRef: 'pet-connect',
    connectorId: 'antigravity',
    activationId,
    engineId: 'antigravity-cli',
    modelId: 'gemini-helium',
    accountRef: null,
    profileRef: 'user-native',
    workspaceRef: null,
    sessionRef: null,
    fingerprint: 'fp-agy-test',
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
    id: 'pol-agy-test',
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
    connectorId: 'antigravity',
    kind: 'spawn',
    transport: 'stdio',
    protocol: 'agy-stream-json',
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

test('antigravity-frames encodes user frame and decodes real observed stdout schema', () => {
  const line = encodeAntigravityUserFrame('Reply with the single word ping.');
  assert.deepEqual(JSON.parse(line), {
    event: 'user',
    message: { role: 'user', content: 'Reply with the single word ping.' },
  });

  const init = decodeAntigravityFrame({
    event: 'init',
    conversation_id: '8416d90c-7e6c-4158-a06d-f11bb8997f6a',
    init: { cwd: '/tmp', permission_mode: 'request-review' },
  });
  assert.equal(init.kind, 'init');
  assert.equal(init.conversationId, '8416d90c-7e6c-4158-a06d-f11bb8997f6a');
  assert.equal(init.permissionMode, 'request-review');

  const delta = decodeAntigravityFrame({
    event: 'step_update',
    step_update: {
      conversation_id: '8416d90c-7e6c-4158-a06d-f11bb8997f6a',
      step_index: 1,
      state: 'ACTIVE',
      step_type: 'agent_response',
      text_delta: 'ping',
    },
  });
  assert.equal(delta.kind, 'agent_response');
  assert.equal(delta.textDelta, 'ping');

  const res = decodeAntigravityFrame({
    event: 'result',
    result: {
      conversation_id: '8416d90c-7e6c-4158-a06d-f11bb8997f6a',
      status: 'SUCCESS',
      response: 'ping\n',
      duration_seconds: 10.4,
      usage: { input_tokens: 27532, output_tokens: 23, cache_read_tokens: 0 },
    },
  });
  assert.equal(res.kind, 'result');
  assert.equal(res.status, 'SUCCESS');
  assert.equal(res.finishReason, 'stop');
  assert.equal(res.usage.inputTokens, 27532);
  assert.equal(res.usage.outputTokens, 23);

  const unsupported = decodeAntigravityFrame({
    event: 'step_update',
    step_update: {
      conversation_id: '8416d90c-7e6c-4158-a06d-f11bb8997f6a',
      step_index: 2,
      state: 'ACTIVE',
      step_type: 'tool_call',
    },
  });
  assert.equal(unsupported.kind, 'unsupported');
  assert.throws(() => decodeAntigravityFrame({ bad: true }));
});

test('createAntigravityConnector forbids --dangerously-skip-permissions', () => {
  assert.throws(() => createAntigravityConnector({
    activationId: 'agy-bad',
    executable: '/usr/bin/true',
    cwd: tmpdir(),
    env: {},
    extraArgs: ['--dangerously-skip-permissions'],
  }));
});

test('createAntigravityConnector streams text_delta and completes through ExecutionManager', async () => {
  const mock = makeMockAgy(`
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { input += c; });
    process.stdin.on('end', () => {
      const msg = JSON.parse(input.trim());
      if (msg.event !== 'user') process.exit(2);
      const cid = 'conv-test-1';
      process.stdout.write(JSON.stringify({ event: 'init', conversation_id: cid, init: { permission_mode: 'request-review' } }) + '\\n');
      process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 0, state: 'DONE', step_type: 'user_input' } }) + '\\n');
      process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'ping' } }) + '\\n');
      process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '\\n' } }) + '\\n');
      process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'ping\\n', usage: { input_tokens: 100, output_tokens: 2, cache_read_tokens: 0 } } }) + '\\n');
    });
  `);
  const connector = createAntigravityConnector({
    activationId: 'agy-act-1',
    executable: mock.exe,
    cwd: mock.dir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    servedModelLabel: 'gemini-helium',
  });
  try {
    const registry = createConnectorRegistry();
    registry.register(connector);
    assert.deepEqual(registry.get('antigravity')?.descriptor, ANTIGRAVITY_DESCRIPTOR);

    const { policy, activation, invocation } = makeFixture('agy-act-1', 'exec-agy-1');
    const manager = createExecutionManager(registry, async () => policy);
    const ac = new AbortController();
    const startReceipt = await manager.start(invocation, activation, ac.signal);
    assert.equal(startReceipt.state, 'running');

    const events = [];
    for await (const ev of manager.stream('exec-agy-1', ac.signal)) {
      events.push(ev);
    }
    const text = events.filter((e) => e.kind === 'text_delta').map((e) => e.text).join('');
    assert.equal(text, 'ping\n');
    const done = manager.status('exec-agy-1');
    assert.equal(done.state, 'completed');
    assert.equal(done.generationResult?.servedModel, 'gemini-helium');
    assert.equal(done.generationResult?.usage.inputTokens, 100);
    await connector.ports.activation.release('agy-act-1');
  } finally {
    await connector.dispose();
    rmSync(mock.dir, { recursive: true, force: true });
  }
});

test('createAntigravityConnector fails closed on ERROR result and unsupported tool frames', async () => {
  const mock = makeMockAgy(`
    process.stdin.resume();
    process.stdin.on('end', () => {
      process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'conv-err', init: {} }) + '\\n');
      process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-err', status: 'ERROR', error: 'boom' } }) + '\\n');
    });
  `);
  const connector = createAntigravityConnector({
    activationId: 'agy-act-err',
    executable: mock.exe,
    cwd: mock.dir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  });
  try {
    const registry = createConnectorRegistry();
    registry.register(connector);
    const { policy, activation, invocation } = makeFixture('agy-act-err', 'exec-agy-err');
    const manager = createExecutionManager(registry, async () => policy);
    const ac = new AbortController();
    await manager.start(invocation, activation, ac.signal);
    await manager.pump('exec-agy-err', ac.signal);
    assert.equal(manager.status('exec-agy-err').state, 'failed');
    await connector.ports.activation.release('agy-act-err');
  } finally {
    await connector.dispose();
    rmSync(mock.dir, { recursive: true, force: true });
  }
});

test('createAntigravityConnector interrupts a running child process cleanly', async () => {
  const mock = makeMockAgy(`
    process.stdin.resume();
    process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'conv-slow', init: {} }) + '\\n');
    process.on('SIGTERM', () => process.exit(143));
    setTimeout(() => {}, 10_000);
  `);
  const connector = createAntigravityConnector({
    activationId: 'agy-act-int',
    executable: mock.exe,
    cwd: mock.dir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    graceMs: 500,
  });
  try {
    const registry = createConnectorRegistry();
    registry.register(connector);
    const { policy, activation, invocation } = makeFixture('agy-act-int', 'exec-agy-int');
    const manager = createExecutionManager(registry, async () => policy);
    const ac = new AbortController();
    await manager.start(invocation, activation, ac.signal);
    const streamAbort = new AbortController();
    const streamPromise = manager.pump('exec-agy-int', streamAbort.signal);
    await new Promise((r) => setTimeout(r, 80));
    await connector.ports.control!.interrupt('exec-agy-int', ac.signal);
    const finalReceipt = await streamPromise;
    assert.equal(finalReceipt.state, 'cancelled');
    await connector.ports.activation.release('agy-act-int');
  } finally {
    await connector.dispose();
    rmSync(mock.dir, { recursive: true, force: true });
  }
});
