import test from 'node:test';
import assert from 'node:assert/strict';
import {createOllamaInventory, type OllamaDetails, type OllamaModel} from '../src/ollama-inventory.ts';
import {createOllamaConnector} from '../src/ollama.ts';

/** Opt-in. `npm test` does not set this and does not contact a daemon. */
if (process.env.INFERENCE_CONNECT_LIVE_OLLAMA === '1') {
 const signal = () => AbortSignal.timeout(20000);
 test('live loopback discovery observes identity and refuses missing or cloud names', {timeout: 60000}, async () => {
  const inspect = createOllamaInventory({timeoutMs: 15000});
  const before = await inspect(null, signal());
  assert.equal(before.version.state, 'observed');
  if (before.version.state === 'observed') assert.match(before.version.value, /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/);
  assert.equal(before.installed.state, 'observed');
  assert.equal(before.resident.state, 'observed');
  assert.equal(before.selected.state, 'not_requested');
  if (before.installed.state !== 'observed' || before.resident.state !== 'observed') return;
  const installed = before.installed.value;
  assert.ok(installed.length > 0);
  assert.equal(new Set(installed.map(m => m.name)).size, installed.length);
  const residentBefore = before.resident.value.map(r => r.model.name).sort();
  let qualified = 0;
  for (const model of installed) {
   const shown = await inspect(model.name, signal());
   assert.equal(shown.installed.state, 'observed');
   if (/(?:^|[:_-])cloud(?:$|[:_-])/i.test(model.name)) {
    assert.throws(() => createOllamaConnector({activationId: 'live', model: model.name, localOnlyConfirmed: true}), /invalid Ollama config/);
    continue;
   }
   const connector = createOllamaConnector({activationId: 'live', model: model.name, localOnlyConfirmed: true, timeoutMs: 15000});
   try {
    if (model.remoteHint || shown.selected.state === 'unavailable') {
     await assert.rejects(connector.ports.discovery.inspect(signal()), /HTTP status|configured local model not available|text completion not discovered/);
     continue;
    }
    assert.equal(shown.selected.state, 'observed');
    if (shown.selected.state !== 'observed') continue;
    assertDiscovered(model, shown.selected.value);
    if (!shown.selected.value.nativeCapabilities.includes('completion')) {
     await assert.rejects(connector.ports.discovery.inspect(signal()), /text completion not discovered/);
     continue;
    }
    const found = await connector.ports.discovery.inspect(signal());
    assert.equal(found.descriptor.id, 'ollama');
    assert.ok(found.capabilityIds.includes('input.text'));
    assert.ok(found.capabilityIds.includes('output.text'));
    assert.equal(found.capabilityIds.includes('tool.function_call'), shown.selected.value.nativeCapabilities.includes('tools'));
    assert.equal(found.capabilityIds.includes('input.image'), shown.selected.value.nativeCapabilities.includes('vision'));
    const thinking = shown.selected.value.reasoning.state === 'known' ? shown.selected.value.reasoning.values!.some(v => v !== false) : shown.selected.value.nativeCapabilities.includes('thinking');
    assert.equal(found.capabilityIds.includes('model.reasoning'), thinking);
    qualified++;
   } finally {
    await connector.dispose();
   }
  }
  assert.ok(qualified >= 1);
  const missing = await inspect('missing:test', signal());
  assert.equal(missing.selected.state, 'unavailable');
  const absent = createOllamaConnector({activationId: 'live', model: 'missing:test', localOnlyConfirmed: true, timeoutMs: 8000});
  try {
   await assert.rejects(absent.ports.discovery.inspect(signal()), /configured local model not available/);
  } finally {
   await absent.dispose();
  }
  assert.throws(() => createOllamaConnector({activationId: 'live', model: 'llama3.2:cloud', localOnlyConfirmed: true}), /invalid Ollama config/);
  const after = await inspect(null, signal());
  assert.equal(after.installed.state, 'observed');
  assert.equal(after.resident.state, 'observed');
  if (after.installed.state === 'observed') assert.deepEqual(after.installed.value.map(m => [m.name, m.digest]), installed.map(m => [m.name, m.digest]));
  if (after.resident.state === 'observed') assert.deepEqual(after.resident.value.map(r => r.model.name).sort(), residentBefore);
 });
}

function assertDiscovered(listed: OllamaModel, details: OllamaDetails) {
 assert.equal(details.model.remoteHint, false);
 assert.equal(details.model.name, listed.name);
 assert.equal(details.model.digest, listed.digest);
 assert.ok(listed.digest);
 assert.ok(details.nativeCapabilities.length > 0);
}
