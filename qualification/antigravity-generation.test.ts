import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAntigravityConnector,
  createConnectorRegistry,
  createExecutionManager,
  type Activation,
  type Binding,
  type Invocation,
  type UsagePolicy,
  type UseContext,
} from '../src/index.ts';

const LIVE = process.env.INFERENCE_CONNECT_LIVE_AGY === '1';

test('IC-AGY-2: live Antigravity text stream via ExecutionManager', { skip: !LIVE }, async () => {
  const executable = process.env.AGY_BIN || '/Users/teka/.local/bin/agy';
  const cwd = process.env.AGY_CWD || '/Users/teka/TKProjets';
  const activationId = 'agy-qualify-live-1';
  const executionId = `exec-agy-live-${Date.now()}`;

  const connector = createAntigravityConnector({
    activationId,
    executable,
    cwd,
    env: {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: process.env.HOME ?? '',
      LANG: process.env.LANG ?? 'en_US.UTF-8',
    },
    disableSlashCommands: true,
    turnTimeoutMs: 45_000,
    graceMs: 2_000,
  });

  const registry = createConnectorRegistry();
  registry.register(connector);

  const binding: Binding = {
    schemaVersion: 'execution-binding/v1',
    id: `bind-${executionId}`,
    consumerRef: 'inference-connect-qualify',
    connectorId: 'antigravity',
    activationId,
    engineId: 'antigravity-cli',
    modelId: null,
    accountRef: null,
    profileRef: 'user-native',
    workspaceRef: null,
    sessionRef: null,
    fingerprint: 'fp-agy-qualify-live',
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
    id: 'pol-agy-qualify-live',
    bindingFingerprint: binding.fingerprint,
    context: use,
    decision: 'allowed',
    source: 'https://example.invalid/qualify-local',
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
    prompt: 'Reply with the single word ping.',
    contextRefs: [],
    requiredCapabilities: ['input.text', 'output.text', 'execution.streaming'],
    use,
  };

  try {
    const manager = createExecutionManager(registry, async () => policy);
    const ac = new AbortController();
    const startReceipt = await manager.start(invocation, activation, ac.signal);
    assert.equal(startReceipt.state, 'running');

    const deltas: string[] = [];
    for await (const ev of manager.stream(executionId, ac.signal)) {
      if (ev.kind === 'text_delta') deltas.push(ev.text);
    }
    const text = deltas.join('').trim();
    const done = manager.status(executionId);
    console.log(JSON.stringify({ executionId, state: done.state, text, generationResult: done.generationResult }));
    assert.equal(done.state, 'completed');
    assert.match(text, /ping/i);
    await connector.ports.activation.release(activationId);
  } finally {
    await connector.dispose();
  }
});
