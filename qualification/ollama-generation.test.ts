import test from 'node:test';
import assert from 'node:assert/strict';
import {createOllamaInventory} from '../src/ollama-inventory.ts';
import {createOllamaConnector} from '../src/ollama.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import type {Activation, Event, Invocation} from '../src/contracts.ts';

/** Opt-in. `npm test` does not set this and does not contact a daemon. */
if (process.env.INFERENCE_CONNECT_LIVE_OLLAMA === '1') {
 const signal = () => AbortSignal.timeout(90000);
 test('live loopback text streams one prompt and one caller-owned follow-up', {timeout: 180000}, async () => {
  const inspect = createOllamaInventory({timeoutMs: 15000});
  const listed = await inspect(null, signal());
  assert.equal(listed.installed.state, 'observed');
  if (listed.installed.state !== 'observed') return;
  const names = listed.installed.value.map(model => model.name);
  let model = '';
  for (const name of names) {
   if (/(?:^|[:_-])cloud(?:$|[:_-])/i.test(name)) continue;
   const shown = await inspect(name, signal());
   if (shown.selected.state === 'observed' && !shown.selected.value.model.remoteHint && shown.selected.value.nativeCapabilities.includes('completion')) {
    model = name;
    break;
   }
  }
  assert.ok(model);
  const connector = createOllamaConnector({activationId: 'live', model, localOnlyConfirmed: true, timeoutMs: 90000});
  const registry = createConnectorRegistry();
  registry.register(connector);
  const manager = createExecutionManager(registry, async request => ({schemaVersion: 'usage-policy/v1', id: 'live-policy', bindingFingerprint: request.binding.fingerprint, context: request.use, decision: 'allowed', source: 'https://example.invalid/live', reviewedAt: '2020-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', conditions: []}));
  const activation: Activation = {schemaVersion: 'activation/v1', id: 'live', connectorId: 'ollama', kind: 'attach', transport: 'http', protocol: 'ollama-http', ownership: 'borrowed', lifecycle: 'one-shot'};
  const base = (id: string, prompt: string, conversation?: Invocation['conversation']): Invocation => ({schemaVersion: 'invocation/v1', id, binding: {schemaVersion: 'execution-binding/v1', id: 'b-' + id, consumerRef: 'live', connectorId: 'ollama', activationId: 'live', engineId: 'ollama', modelId: model, accountRef: null, profileRef: 'local', workspaceRef: null, sessionRef: null, fingerprint: 'live'}, prompt, contextRefs: [], requiredCapabilities: ['output.text', 'execution.streaming'], use: {trigger: 'user', execution: 'interactive', authentication: 'none', billing: 'local', integration: 'personal', distribution: 'private', purpose: 'model-inference'}, controls: {maxOutputTokens: 24}, ...(conversation ? {conversation} : {})});
  try {
   const first = await run(manager, activation, base('live-a', 'Reply with the single word ping.'));
   const second = await run(manager, activation, base('live-b', 'Reply with the single word pong.', {system: 'Answer with one word.', history: [{role: 'user', content: 'Reply with the single word ping.'}, {role: 'assistant', content: 'ping'}]}));
   const after = await inspect(null, signal());
   assert.equal(after.installed.state, 'observed');
   if (after.installed.state === 'observed') assert.deepEqual(after.installed.value.map(item => item.name), names);
   console.log('IC3G2 ' + JSON.stringify({model, first, second, resident: after.resident}));
  } finally {
   await connector.dispose();
  }
 });
}

async function run(manager: ReturnType<typeof createExecutionManager>, activation: Activation, request: Invocation) {
 const signal = AbortSignal.timeout(90000);
 const started = await manager.start(request, activation, signal);
 assert.equal(started.state, 'running');
 assert.equal(started.nativeSessionRef, null);
 const events: Event[] = [];
 for await (const event of manager.stream(request.id, signal)) events.push(event);
 const text = events.filter(event => event.kind === 'text_delta').map(event => event.kind === 'text_delta' ? event.text : '').join('');
 assert.ok(text.trim().length > 0);
 assert.ok(Buffer.byteLength(text) <= 4096);
 assert.equal(events.at(-1)?.kind, 'completed');
 assert.deepEqual(events.map(event => event.kind).filter(kind => kind !== 'text_delta'), ['completed']);
 const done = events.at(-1);
 assert.ok(done && done.kind === 'completed' && done.result);
 if (done?.kind === 'completed' && done.result) {
  assert.equal(done.result.servedModel, request.binding.modelId);
  assert.equal(done.result.reasoningTraceObserved, false);
 }
 const receipt = manager.status(request.id);
 assert.equal(receipt.state, 'completed');
 assert.equal(receipt.servedModel, request.binding.modelId);
 assert.equal(receipt.nativeSessionRef, null);
 assert.equal(receipt.requestedControls?.maxOutputTokens, 24);
 await manager.release(request.id);
 return {text, events: events.length, finishReason: done?.kind === 'completed' ? done.result?.finishReason ?? null : null};
}
