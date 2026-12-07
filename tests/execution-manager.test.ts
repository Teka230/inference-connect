import test from 'node:test';
import assert from 'node:assert/strict';
import {createExecutionManager} from '../src/execution-manager.ts';
import type {Activation,Invocation,UsagePolicy,Event} from '../src/contracts.ts';
import type {Connector} from '../src/sdk.ts';
const use={trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'} as const;
const request:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'fixture',activationId:'a',engineId:'fixture',modelId:null,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'hello',contextRefs:[],requiredCapabilities:[],use};
const activation:Activation={schemaVersion:'activation/v1',id:'a',connectorId:'fixture',kind:'attach',transport:'fixture',protocol:'fixture',ownership:'borrowed',lifecycle:'one-shot'};
const policy:UsagePolicy={schemaVersion:'usage-policy/v1',id:'p',bindingFingerprint:'fixture',context:use,decision:'allowed',source:'https://example.invalid/policy',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]};
function fixture(fail=false){
 let starts=0;let releases=0;
 const descriptor={schemaVersion:'connector/v1',id:'fixture',version:'1',ports:['discovery','activation','invocation','events']} as const;
 const c:Connector={descriptor,ports:{discovery:{async inspect(){return {descriptor,capabilityIds:[]};}},activation:{async activate(){return {connectionRef:'c'};},async release(){releases++;}},invocation:{async start(){starts++;if(fail)throw Error('lost acknowledgment');return {executionId:'r',nativeTurnRef:null};}},events:{async *events(id,after){yield {schemaVersion:'execution-event/v1',executionId:id,seq:after+1,at:new Date().toISOString(),kind:'completed'} as Event;}}}};
 return {c,counts:()=>({starts,releases})};
}
const signal=()=>new AbortController().signal;
test('policy denial happens before activation or invocation',async()=>{
 const f=fixture();const m=createExecutionManager({get:()=>f.c},async()=>null);
 await assert.rejects(m.start(request,activation,signal()));assert.equal(f.counts().starts,0);
});
test('acknowledged lifecycle and terminal release',async()=>{
 const f=fixture();const m=createExecutionManager({get:()=>f.c},async()=>policy);
 assert.equal((await m.start(request,activation,signal())).state,'running');
 await assert.rejects(m.release('r'));
 assert.equal((await m.pump('r',signal())).state,'completed');
 await m.release('r');await m.release('r');assert.deepEqual(f.counts(),{starts:1,releases:1});
});
test('ambiguous start is disconnected, never automatically retried',async()=>{
 const f=fixture(true);const m=createExecutionManager({get:()=>f.c},async()=>policy);
 assert.equal((await m.start(request,activation,signal())).state,'disconnected');
 await assert.rejects(m.start(request,activation,signal()));await assert.rejects(m.release('r'));assert.equal(f.counts().starts,1);
});

test('stream reports disconnection on invalid sequence rather than completing',async()=>{
 const f=fixture();f.c.ports.events.events=async function*(id,after){yield {schemaVersion:'execution-event/v1',executionId:id,seq:after+2,at:new Date().toISOString(),kind:'completed'};};
 const m=createExecutionManager({get:()=>f.c},async()=>policy);await m.start(request,activation,signal());const seen:Event[]=[];
 for await(const e of m.stream('r',signal()))seen.push(e);
 assert.deepEqual(seen.map(e=>[e.seq,e.kind]),[[3,'disconnected']]);assert.equal(m.status('r').state,'disconnected');
});
