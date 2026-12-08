import test from 'node:test';
import assert from 'node:assert/strict';
import {loadConsumerMigration,migrationBinding} from '../src/consumer-migration.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import {policyGate} from '../src/policy.ts';
import type {Activation,Event,Invocation,UsagePolicy} from '../src/contracts.ts';
import type {Connector} from '../src/sdk.ts';
const now=Date.parse('2026-12-08T12:00:00.000Z');
const use={trigger:'user' as const,execution:'interactive' as const,authentication:'none' as const,billing:'local' as const,integration:'personal' as const,distribution:'private' as const,purpose:'model-inference' as const};
const preflight={schemaVersion:'migration-preflight/v1',observedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',featuresDisabled:['apps','shell'],inventoriesEmpty:['apps','hooks','mcp','plugins','skills']};
function profile(over:Record<string,unknown>={}){
 const body={schemaVersion:'consumer-migration/v1' as const,id:'isolated',class:'isolated-runtime' as const,consumerRef:'host',fingerprint:'fingerprint-isolated',authentication:'none' as const,accountRef:null,preflight};
 return {...body,...over};
}
const request={profileId:'isolated',bindingId:'binding',connectorId:'fixture',activationId:'activation',engineId:'fixture',modelId:null,workspaceRef:null};
test('a preflighted isolated profile yields one sessionless binding',async()=>{
 const raw=profile();
 const catalog=loadConsumerMigration([raw,profile({id:'dedicated',class:'dedicated-account',fingerprint:'fingerprint-dedicated',authentication:'external-session',accountRef:'account-dedicated'})]);
 raw.fingerprint='changed';
 const binding=migrationBinding(catalog,request,now);
 assert.equal(binding.fingerprint,'fingerprint-isolated');
 assert.equal(binding.accountRef,null);
 assert.equal(binding.sessionRef,null);
 assert.equal(binding.profileRef,'isolated');
 binding.consumerRef='mutated';
 assert.equal(migrationBinding(catalog,request,now).consumerRef,'host');
 const dedicated=migrationBinding(catalog,{...request,profileId:'dedicated'},now);
 assert.equal(dedicated.accountRef,'account-dedicated');
 const policy:UsagePolicy={schemaVersion:'usage-policy/v1',id:'policy',bindingFingerprint:binding.fingerprint,context:use,decision:'allowed',source:'https://example.invalid/policy',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]};
 assert.equal(policyGate(binding,use,policy,now).allowed,true);
 let starts=0;
 const descriptor={schemaVersion:'connector/v1' as const,id:'fixture',version:'1',ports:['discovery','activation','invocation','events'] as const};
 const connector:Connector={descriptor,ports:{discovery:{async inspect(){return {descriptor,capabilityIds:[]};}},activation:{async activate(){return {connectionRef:'connection'};},async release(){}},invocation:{async start(){starts+=1;return {executionId:'run',nativeTurnRef:null};}},events:{async *events(id,after){const event:Event={schemaVersion:'execution-event/v1',executionId:id,seq:after+1,at:new Date().toISOString(),kind:'completed'};yield event;}}}};
 const invocation:Invocation={schemaVersion:'invocation/v1',id:'run',binding,prompt:'hello',contextRefs:[],requiredCapabilities:[],use};
 const activation:Activation={schemaVersion:'activation/v1',id:'activation',connectorId:'fixture',kind:'attach',transport:'fixture',protocol:'fixture',ownership:'borrowed',lifecycle:'one-shot'};
 const manager=createExecutionManager({get:()=>connector},async()=>policy);
 assert.equal((await manager.start(invocation,activation,new AbortController().signal)).state,'running');
 assert.equal(starts,1);
});
test('unpreflighted and foreign profiles do not become bindings',()=>{
 const catalog=loadConsumerMigration([
  profile(),
  profile({id:'user',class:'user-profile',fingerprint:'fingerprint-user',authentication:'native',preflight:null}),
  profile({id:'inherited',class:'inherited-process',fingerprint:'fingerprint-inherited',authentication:'native',preflight:null})
 ]);
 assert.throws(()=>migrationBinding(catalog,{...request,profileId:'user'},now),/migration profile blocked/);
 assert.throws(()=>migrationBinding(catalog,{...request,profileId:'inherited'},now),/migration profile blocked/);
 assert.throws(()=>migrationBinding(catalog,{...request,profileId:'missing'},now),/migration profile missing/);
 const stale=loadConsumerMigration([profile({preflight:{...preflight,expiresAt:'2020-06-01T00:00:00.000Z'}})]);
 assert.throws(()=>migrationBinding(stale,request,now),/migration preflight rejected/);
 assert.throws(()=>loadConsumerMigration([profile({preflight:{...preflight,featuresDisabled:['apps']}})]),/invalid consumer migration/);
 assert.throws(()=>loadConsumerMigration([profile(),profile({id:'other'})]),/invalid consumer migration/);
 assert.throws(()=>loadConsumerMigration([profile({accountRef:'secret-file'})]),/invalid consumer migration/);
 assert.throws(()=>loadConsumerMigration([profile({id:'user',class:'user-profile',fingerprint:'fingerprint-user',authentication:'native',preflight})]),/invalid consumer migration/);
 assert.throws(()=>migrationBinding({profiles:[]},request,now),/invalid consumer migration/);
 assert.throws(()=>migrationBinding(catalog,{...request,sessionRef:'session'},now),/invalid consumer migration/);
});
