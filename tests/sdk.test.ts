import test from 'node:test';
import assert from 'node:assert/strict';
import {createConnectorRegistry} from '../src/index.ts';
function fixture() {
 const descriptor={schemaVersion:'connector/v1',id:'fixture',version:'1',ports:['discovery','activation','invocation','events']};
 return {descriptor,ports:{
 discovery:{async inspect(){return {descriptor,capabilityIds:[]};}},
 activation:{async activate(){return {connectionRef:'local'};},async release(){}},
 invocation:{async start(){return {executionId:'run',nativeTurnRef:null};}},
 events:{async *events(){}}
 }};
}
test('registers required ports without inventing optional ports',()=>{
 const r=createConnectorRegistry();r.register(fixture());assert.equal(r.get('fixture')?.ports.session,undefined);assert.equal(r.list().length,1);
});
test('rejects duplicate identity, unknown and duplicate declared ports',()=>{
 const r=createConnectorRegistry();r.register(fixture());assert.throws(()=>r.register(fixture()));
 for(const p of ['bogus','events']) {const f=fixture();f.descriptor.ports.push(p);assert.throws(()=>createConnectorRegistry().register(f));}
});
test('rejects missing methods and undeclared optional ports',()=>{
 const f=fixture();delete f.ports.activation.release;assert.throws(()=>createConnectorRegistry().register(f));
 const g=fixture();g.ports.session={};assert.throws(()=>createConnectorRegistry().register(g));
});
test('snapshots descriptor and binds methods without replacing implementation state',async()=>{
 const f=fixture();const r=createConnectorRegistry();r.register(f);f.descriptor.ports.length=0;f.ports.activation.activate=async()=>({connectionRef:'changed'});
 assert.equal(r.list()[0].ports.length,4);assert.equal((await r.get('fixture')!.ports.activation.activate({},new AbortController().signal)).connectionRef,'local');
});
