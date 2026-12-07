import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createOllamaInventory} from '../src/ollama-inventory.ts';
const model={name:'fixture:latest',model:'fixture:latest',digest:'a'.repeat(64),size:4000,details:{family:'fixture',quantization_level:'Q4_K_M',parameter_size:'8B'}};
const signal=()=>new AbortController().signal;
async function fixture(responses:Record<string,unknown>,fn:(port:number,hits:string[])=>Promise<void>){
 const hits:string[]=[];const s=createServer((req,res)=>{const path=req.url??'';hits.push(req.method+' '+path);req.resume();if(!Object.hasOwn(responses,path)){res.writeHead(404);res.end();return;}res.setHeader('content-type','application/json');res.end(JSON.stringify(responses[path]));});
 await new Promise<void>((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});try{const a=s.address();if(!a||typeof a==='string')throw Error('address');await fn(a.port,hits);}finally{await new Promise<void>(r=>{s.close(()=>r());s.closeAllConnections();});}
}
test('passive inventory distinguishes declared context and allocated memory',async()=>{
 await fixture({'/api/version':{version:'0.20.1'},'/api/tags':{models:[model]},'/api/ps':{models:[{...model,context_length:4096,size_vram:3000,expires_at:'2026-12-03T15:00:00Z'}]},'/api/show':{capabilities:['completion','thinking','vision','tools'],thinking:{values:['low','high'],default:'low'},model_info:{'general.architecture':'fixture','fixture.context_length':32768},license:'not retained'}},async(port,hits)=>{
  const v=await createOllamaInventory({port})(model.name,signal());assert.deepEqual(v.version,{state:'observed',value:'0.20.1'});assert.equal(v.installed.state,'observed');if(v.installed.state==='observed')assert.equal(v.installed.value[0].digest,model.digest);assert.equal(v.resident.state,'observed');if(v.resident.state==='observed'){assert.equal(v.resident.value[0].contextTokens,4096);assert.equal(v.resident.value[0].vramBytes,3000);}assert.equal(v.selected.state,'observed');if(v.selected.state==='observed'){assert.equal(v.selected.value.declaredContextTokens,32768);assert.deepEqual(v.selected.value.reasoning,{state:'known',values:['low','high'],default:'low'});assert.ok(v.selected.value.nativeCapabilities.includes('vision'));assert.equal('license' in v.selected.value,false);}assert.deepEqual(hits.sort(),['GET /api/ps','GET /api/tags','GET /api/version','POST /api/show']);
 });
});
test('missing endpoints and empty inventories remain distinct; no show for missing model',async()=>{
 await fixture({'/api/tags':{models:[]}},async(port,hits)=>{const v=await createOllamaInventory({port})(model.name,signal());assert.deepEqual(v.installed,{state:'observed',value:[]});assert.equal(v.version.state,'unavailable');assert.equal(v.resident.state,'unavailable');assert.equal(v.selected.state,'unavailable');assert.ok(!hits.includes('POST /api/show'));});
});
test('duplicate model identity and malformed resident list are invalid, not empty',async()=>{
 await fixture({'/api/tags':{models:[model,model]},'/api/ps':{models:[{name:'bad name'}]},'/api/version':{version:'bad'}},async(port,hits)=>{const v=await createOllamaInventory({port})(null,signal());assert.equal(v.installed.state,'invalid');assert.equal(v.resident.state,'invalid');assert.equal(v.version.state,'invalid');assert.equal(v.selected.state,'not_requested');assert.equal(hits.length,3);});
});
test('cloud hints and unknown metadata do not imply local or qualified capability',async()=>{
 const m={name:'fixture:cloud',remote_host:'cloud.example',digest:'bad'};await fixture({'/api/tags':{models:[m]},'/api/ps':{models:[]},'/api/show':{capabilities:['embedding'],model_info:{'other.context_length':99}}},async(port)=>{const v=await createOllamaInventory({port})(m.name,signal());assert.equal(v.selected.state,'observed');if(v.selected.state==='observed'){assert.equal(v.selected.value.model.remoteHint,true);assert.equal(v.selected.value.model.digest,null);assert.equal(v.selected.value.declaredContextTokens,null);assert.deepEqual(v.selected.value.reasoning,{state:'unknown'});assert.deepEqual(v.selected.value.nativeCapabilities,['embedding']);}});
});
test('pre-aborted or invalid selection dispatches no HTTP calls',async()=>{await fixture({},async(port,hits)=>{const inspect=createOllamaInventory({port});const c=new AbortController();c.abort();await assert.rejects(inspect(model.name,c.signal));await assert.rejects(inspect('http://other',signal()));assert.equal(hits.length,0);});});
