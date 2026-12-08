import test from 'node:test';
import assert from 'node:assert/strict';
import {loadRegistryCatalog,registryCapabilityIds,registryPolicy} from '../src/registry-bridge.ts';
import {policyGate} from '../src/policy.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import type {Activation,Event,Invocation,UseContext} from '../src/contracts.ts';
import type {Connector} from '../src/sdk.ts';
const now=Date.parse('2026-12-08T12:00:00.000Z');
const use:UseContext={trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'};
const binding={schemaVersion:'execution-binding/v1' as const,id:'b',consumerRef:'test',connectorId:'fixture',activationId:'a',engineId:'fixture',modelId:null,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'};
const request:Invocation={schemaVersion:'invocation/v1',id:'r',binding,prompt:'hello',contextRefs:[],requiredCapabilities:['execution.streaming'],use};
const activation:Activation={schemaVersion:'activation/v1',id:'a',connectorId:'fixture',kind:'attach',transport:'fixture',protocol:'fixture',ownership:'borrowed',lifecycle:'one-shot'};
const signal=()=>new AbortController().signal;
function proof(ref='https://example.invalid/policy',expiresAt='2099-01-01T00:00:00.000Z',kind='contract_test'){
 return {kind,ref,observedAt:'2020-01-01T00:00:00.000Z',scopeFingerprint:'fixture',expiresAt};
}
function capability(over:Record<string,unknown>={}){
 return {support:'native',availability:'available',authorization:'allowed',qualification:'passed',constraints:{required:true},evidence:[proof()],...over};
}
function profile(over:Record<string,unknown>={}){
 const scope={engineId:'fixture',connectorId:'fixture',engineVersion:null,protocolVersion:null,providerId:null,modelId:null,profileId:'local',accountRef:null,consumerRef:'test',workspaceRef:null,sessionRef:null,fingerprint:'fixture'};
 return {schemaVersion:'inference-profile/v1',id:'profile-1',observedAt:'2020-01-01T00:00:00Z',scope:{...scope,...(over.scope as object|undefined)},capabilities:{'execution.streaming':capability()},resourceInventories:{models:{state:'unknown',refs:[],evidence:[]}},...over,scope:{...scope,...(over.scope as object|undefined)}};
}
function envelope(body=profile(),context:UseContext=use){return {schemaVersion:'registry-bridge/v1',profile:body,use:context};}
function ask(catalog:ReturnType<typeof loadRegistryCatalog>,required:string[]=['execution.streaming'],extra:Record<string,unknown>={}){
 return registryPolicy(catalog,{binding,use,required,...extra},now);
}
test('one eligible fixture becomes policy metadata for the declared use',async()=>{
 assert.equal(registryCapabilityIds.length,89);
 assert.equal(registryCapabilityIds.includes('security.tool_free'),true);
 const raw=envelope(profile({capabilities:{'execution.streaming':capability({evidence:[proof('https://example.invalid/b','2030-01-01T00:00:00Z'),proof('https://example.invalid/a','2099-01-01T00:00:00Z','live_probe')]})}}));
 const catalog=loadRegistryCatalog([raw]);
 raw.profile.id='changed';
 const policy=ask(catalog);
 assert.equal(policy.id,'profile-1');
 assert.equal(policy.decision,'allowed');
 assert.equal(policy.source,'https://example.invalid/a');
 assert.equal(policy.reviewedAt,'2020-01-01T00:00:00.000Z');
 assert.equal(policy.expiresAt,'2030-01-01T00:00:00.000Z');
 assert.equal(policyGate(binding,use,policy,now).allowed,true);
 assert.equal(policyGate(binding,{...use,purpose:'agent-task'},policy,now).allowed,false);
 policy.decision='denied';
 assert.equal(ask(catalog).decision,'allowed');
 let starts=0;
 const descriptor={schemaVersion:'connector/v1' as const,id:'fixture',version:'1',ports:['discovery','activation','invocation','events'] as const};
 const connector:Connector={descriptor,ports:{discovery:{async inspect(){return {descriptor,capabilityIds:[]};}},activation:{async activate(){return {connectionRef:'c'};},async release(){}},invocation:{async start(){starts+=1;return {executionId:'r',nativeTurnRef:null};}},events:{async *events(id,after){const event:Event={schemaVersion:'execution-event/v1',executionId:id,seq:after+1,at:new Date().toISOString(),kind:'completed'};yield event;}}}};
 const manager=createExecutionManager({get:()=>connector},async invocation=>registryPolicy(catalog,{binding:invocation.binding,use:invocation.use,required:[...invocation.requiredCapabilities]}));
 assert.equal((await manager.start(request,activation,signal())).state,'running');
 assert.equal(starts,1);
});
test('ineligible observations do not start a connector',async()=>{
 const catalog=loadRegistryCatalog([envelope(profile({capabilities:{'security.tool_free':{support:'unknown',availability:'unknown',authorization:'unknown',qualification:'untested',constraints:{required:true},evidence:[]}}}))]);
 assert.throws(()=>ask(catalog,['security.tool_free']),/registry capability mismatch/);
 const cases:[unknown,RegExp][]=[
  [envelope(profile({capabilities:{'execution.streaming':capability({support:'emulated'})}})),/registry capability mismatch/],
  [envelope(profile({capabilities:{'execution.streaming':capability({evidence:[proof('fixture-note')]})}})),/registry capability mismatch/],
  [envelope(profile({capabilities:{'execution.streaming':capability({evidence:[proof('https://example.invalid/policy','2020-06-01T00:00:00.000Z')]})}})),/registry capability mismatch/],
  [envelope(profile({capabilities:{'execution.streaming':capability({authorization:'approval_required'})}})),/registry capability mismatch/],
  [envelope(profile(),{...use,purpose:'agent-task'}),/registry use mismatch/],
  [envelope(profile({observedAt:'2099-01-01T00:00:00.000Z'})),/registry observation rejected/],
  [envelope(profile({scope:{consumerRef:'other'}})),/registry scope mismatch/]
 ];
 for(const [input,error] of cases)assert.throws(()=>ask(loadRegistryCatalog([input])),error);
 const emulated=loadRegistryCatalog([envelope(profile({capabilities:{'execution.streaming':capability({support:'emulated'})}}))]);
 assert.equal(ask(emulated,['execution.streaming'],{allowEmulated:true}).decision,'allowed');
 const first=envelope();const second=envelope(profile({id:'profile-2',scope:{engineVersion:'other'}}));
 assert.throws(()=>ask(loadRegistryCatalog([first,second])),/registry ambiguity/);
 let starts=0;
 const descriptor={schemaVersion:'connector/v1' as const,id:'fixture',version:'1',ports:['discovery','activation','invocation','events'] as const};
 const connector:Connector={descriptor,ports:{discovery:{async inspect(){return {descriptor,capabilityIds:[]};}},activation:{async activate(){starts+=1;return {connectionRef:'c'};},async release(){}},invocation:{async start(){return {executionId:'r',nativeTurnRef:null};}},events:{async *events(){}}}};
 const manager=createExecutionManager({get:()=>connector},async invocation=>registryPolicy(catalog,{binding:invocation.binding,use:invocation.use,required:[...invocation.requiredCapabilities]},now));
 await assert.rejects(manager.start(request,activation,signal()),/registry capability mismatch/);
 assert.equal(starts,0);
 assert.throws(()=>registryPolicy({entries:[]}, {binding,use,required:['execution.streaming']},now),/invalid registry request/);
});
test('malformed registry fixtures fail before a policy exists',()=>{
 const badCapability={support:'unsupported',availability:'available',authorization:'allowed',qualification:'passed',constraints:{},evidence:[proof()]};
 const samples:unknown[]=[
  null,
  {schemaVersion:'registry-bridge/v1',profile:profile({capabilities:{'not.a.capability':capability()}}),use},
  {schemaVersion:'registry-bridge/v1',profile:profile({capabilities:{'execution.streaming':capability({evidence:[proof('http://example.invalid/policy')]})}}),use},
  {schemaVersion:'registry-bridge/v1',profile:profile({capabilities:{'execution.streaming':capability({evidence:[proof('https://user:pass@example.invalid/policy')]})}}),use},
  {schemaVersion:'registry-bridge/v1',profile:profile({capabilities:{'execution.streaming':badCapability}}),use},
  {schemaVersion:'registry-bridge/v1',profile:profile({capabilities:{'execution.streaming':capability({evidence:[]})}}),use},
  {schemaVersion:'registry-bridge/v1',profile:{...profile(),extra:true},use},
  {schemaVersion:'registry-bridge/v1',profile:profile({resourceInventories:{models:{state:'complete',refs:[],evidence:[]}}}),use},
  [envelope(),envelope()]
 ];
 for(const sample of samples)assert.throws(()=>loadRegistryCatalog(Array.isArray(sample)?sample:[sample]),/invalid registry profile/);
 assert.throws(()=>loadRegistryCatalog(Array.from({length:33},(_item,index)=>envelope(profile({id:'p'+index})))),/invalid registry profile/);
 const catalog=loadRegistryCatalog([envelope()]);
 assert.throws(()=>ask(catalog,[]),/invalid registry request/);
 assert.throws(()=>ask(catalog,['not.a.capability']),/invalid registry request/);
 assert.throws(()=>registryPolicy(catalog,{binding,use,required:['execution.streaming'],preferred:['input.text']},now),/invalid registry request/);
});
