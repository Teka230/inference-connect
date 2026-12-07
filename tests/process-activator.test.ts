import test from 'node:test';
import assert from 'node:assert/strict';
import {createProcessActivator} from '../src/process-activator.ts';
import type {Activation} from '../src/contracts.ts';
const config={id:'fixture',connectorId:'fixture',executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],cwd:process.cwd(),env:{}};
const activation:Activation={schemaVersion:'activation/v1',id:'fixture',connectorId:'fixture',kind:'spawn',transport:'stdio',protocol:'fixture',ownership:'owned',lifecycle:'persistent'};
const signal=()=>new AbortController().signal;
test('owned process is spawned and released, duplicate activation rejected',async()=>{
 const p=createProcessActivator([config],100);
 try{const a=await p.activate(activation,signal());assert.equal(a.connectionRef,'fixture');assert.equal(p.status('fixture'),'running');assert.ok(p.child('fixture').pid);await assert.rejects(p.activate(activation,signal()));}
 finally{await p.release('fixture');}assert.equal(p.status('fixture'),'unknown');
});
test('borrowed or unknown activations cannot spawn a process',async()=>{
 const p=createProcessActivator([config]);await assert.rejects(p.activate({...activation,ownership:'borrowed'},signal()));await assert.rejects(p.activate({...activation,id:'unknown'},signal()));
});
test('pre-aborted activation and relative executable rejected',async()=>{
 const p=createProcessActivator([config]);const c=new AbortController();c.abort();await assert.rejects(p.activate(activation,c.signal));assert.throws(()=>createProcessActivator([{...config,executable:'node'}]));
});
test('missing executable does not leave a registered process',async()=>{
 const p=createProcessActivator([{...config,executable:config.executable+'-does-not-exist'}],100);await assert.rejects(p.activate(activation,signal()));assert.equal(p.status('fixture'),'unknown');
});
