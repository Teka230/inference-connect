import assert from 'node:assert/strict';
import test from 'node:test';
import { createConnectorRegistry } from '../src/sdk.ts';
import { createExecutionManager } from '../src/execution-manager.ts';
import type { Activation, Event, Invocation, UsagePolicy } from '../src/contracts.ts';

const use = {
  trigger: 'user' as const,
  execution: 'interactive' as const,
  authentication: 'native' as const,
  billing: 'local' as const,
  integration: 'personal' as const,
  distribution: 'private' as const,
  purpose: 'agent-task' as const,
};

function makeInvocation(id: string, sessionRef: string | null): Invocation {
  return {
    schemaVersion: 'invocation/v1',
    id,
    binding: {
      schemaVersion: 'execution-binding/v1',
      id: `bind-${id}`,
      consumerRef: 'pet:local-3',
      connectorId: 'mock-multi-turn',
      activationId: 'act-1',
      engineId: 'codex',
      modelId: 'gpt-6-luna',
      accountRef: null,
      profileRef: 'default',
      workspaceRef: null,
      sessionRef,
      fingerprint: 'fp-1',
    },
    prompt: `prompt-${id}`,
    contextRefs: [],
    requiredCapabilities: [],
    use,
  };
}

function makePolicy(fingerprint: string): UsagePolicy {
  return {
    schemaVersion: 'usage-policy/v1',
    id: 'pol-1',
    bindingFingerprint: fingerprint,
    context: use,
    decision: 'allowed',
    source: 'https://example.invalid/policy',
    reviewedAt: '2027-01-01T00:00:00.000Z',
    expiresAt: '2028-01-01T00:00:00.000Z',
    conditions: [],
  };
}

test('AG-1: preserves distinct session, turn and item refs across multiple turns in the same session', async () => {
  const registry = createConnectorRegistry();
  const turns = new Map<string, { session: string; turn: string; item: string }>([
    ['exec-1', { session: 'thread-abc', turn: 'turn-001', item: 'item-111' }],
    ['exec-2', { session: 'thread-abc', turn: 'turn-002', item: 'item-222' }],
  ]);
  registry.register({
    descriptor: { schemaVersion: 'connector/v1', id: 'mock-multi-turn', version: '1.0.0', ports: ['discovery', 'activation', 'invocation', 'events'] },
    ports: {
      discovery: { async inspect() { return { descriptor: { schemaVersion: 'connector/v1', id: 'mock-multi-turn', version: '1.0.0', ports: ['discovery', 'activation', 'invocation', 'events'] }, capabilityIds: [] }; } },
      activation: { async activate() { return { connectionRef: 'conn-1' }; }, async release() {} },
      invocation: {
        async start(req) {
          const meta = turns.get(req.id)!;
          return { executionId: req.id, nativeSessionRef: meta.session, nativeTurnRef: meta.turn };
        },
      },
      events: {
        async *events(executionId, afterSequence): AsyncIterable<Event> {
          const meta = turns.get(executionId)!;
          yield {
            schemaVersion: 'execution-event/v1',
            executionId,
            seq: afterSequence + 1,
            at: new Date().toISOString(),
            kind: 'text_delta',
            text: `reply-${meta.turn}`,
            nativeRef: meta.item,
            nativeSessionRef: meta.session,
            nativeTurnRef: meta.turn,
            nativeItemRef: meta.item,
          };
          yield {
            schemaVersion: 'execution-event/v1',
            executionId,
            seq: afterSequence + 2,
            at: new Date().toISOString(),
            kind: 'completed',
            nativeRef: meta.turn,
            nativeSessionRef: meta.session,
            nativeTurnRef: meta.turn,
            result: { servedModel: 'gpt-6-luna', finishReason: 'completed', usage: {}, reasoningTraceObserved: false },
          };
        },
      },
    },
  });

  const manager = createExecutionManager(registry, async (req) => makePolicy(req.binding.fingerprint));
  const activation: Activation = {
    schemaVersion: 'activation/v1',
    id: 'act-1',
    connectorId: 'mock-multi-turn',
    kind: 'attach',
    transport: 'stdio',
    protocol: 'jsonrpc',
    ownership: 'owned',
    lifecycle: 'persistent',
  };

  const controller = new AbortController();
  const r1 = await manager.start(makeInvocation('exec-1', null), activation, controller.signal);
  assert.equal(r1.nativeSessionRef, 'thread-abc');
  assert.equal(r1.nativeTurnRef, 'turn-001');
  const events1: Event[] = [];
  for await (const ev of manager.stream('exec-1', controller.signal)) events1.push(ev);
  assert.equal(events1[0].nativeRef, 'item-111');
  assert.equal(events1[0].nativeSessionRef, 'thread-abc');
  assert.equal(events1[0].nativeTurnRef, 'turn-001');
  assert.equal(events1[0].nativeItemRef, 'item-111');

  const r2 = await manager.start(makeInvocation('exec-2', 'thread-abc'), activation, controller.signal);
  assert.equal(r2.nativeSessionRef, 'thread-abc');
  assert.equal(r2.nativeTurnRef, 'turn-002');
  assert.notEqual(r1.nativeTurnRef, r2.nativeTurnRef);
  const events2: Event[] = [];
  for await (const ev of manager.stream('exec-2', controller.signal)) events2.push(ev);
  assert.equal(events2[0].nativeSessionRef, 'thread-abc');
  assert.equal(events2[0].nativeTurnRef, 'turn-002');
  assert.equal(events2[0].nativeItemRef, 'item-222');
});

test('AG-1: unknown native session and turn refs remain null (never synthesized)', async () => {
  const registry = createConnectorRegistry();
  registry.register({
    descriptor: { schemaVersion: 'connector/v1', id: 'mock-unknown', version: '1.0.0', ports: ['discovery', 'activation', 'invocation', 'events'] },
    ports: {
      discovery: { async inspect() { return { descriptor: { schemaVersion: 'connector/v1', id: 'mock-unknown', version: '1.0.0', ports: ['discovery', 'activation', 'invocation', 'events'] }, capabilityIds: [] }; } },
      activation: { async activate() { return { connectionRef: 'conn-2' }; }, async release() {} },
      invocation: { async start(req) { return { executionId: req.id, nativeTurnRef: null }; } },
      events: {
        async *events(executionId, afterSequence): AsyncIterable<Event> {
          yield {
            schemaVersion: 'execution-event/v1',
            executionId,
            seq: afterSequence + 1,
            at: new Date().toISOString(),
            kind: 'completed',
            result: { servedModel: 'local-model', finishReason: 'stop', usage: {}, reasoningTraceObserved: false },
          };
        },
      },
    },
  });

  const manager = createExecutionManager(registry, async (req) => makePolicy(req.binding.fingerprint));
  const inv = { ...makeInvocation('exec-u', null), binding: { ...makeInvocation('exec-u', null).binding, connectorId: 'mock-unknown' } };
  const activation: Activation = {
    schemaVersion: 'activation/v1',
    id: 'act-1',
    connectorId: 'mock-unknown',
    kind: 'remote',
    transport: 'http',
    protocol: 'json',
    ownership: 'borrowed',
    lifecycle: 'one-shot',
  };
  const r = await manager.start(inv, activation, new AbortController().signal);
  assert.equal(r.nativeSessionRef, null);
  assert.equal(r.nativeTurnRef, null);
  const done = await manager.pump('exec-u', new AbortController().signal);
  assert.equal(done.nativeSessionRef, null);
  assert.equal(done.nativeTurnRef, null);
});
