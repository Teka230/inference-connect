import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type IncomingMessage} from 'node:http';
import {classifyOllamaActivation,createOllamaResidency} from '../src/ollama-residency.ts';
const model='fixture:latest';
const signal=()=>new AbortController().signal;
const allow=(action:'load'|'unload')=>({decision:'allow' as const,action});
const listed={name:model,model};
async function read(req:IncomingMessage){const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const text=Buffer.concat(chunks).toString('utf8');return text?JSON.parse(text):undefined;}
async function fixture(fn:(port:number,hits:()=>{path:string;body:unknown}[])=>Promise<void>,respond:(path:string,body:unknown)=>{status?:number;body:unknown}){
 const hits:{path:string;body:unknown}[]=[];
 const server=createServer(async(req,res)=>{const path=req.url??'';const body=await read(req);hits.push({path,body});const out=respond(path,body);res.statusCode=out.status??200;res.setHeader('content-type','application/json');res.end(JSON.stringify(out.body));});
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try{const addr=server.address();if(!addr||typeof addr==='string')throw Error('address');await fn(addr.port,()=>hits);}finally{await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});}
}
const idle={model,response:'',done:true};
test('a denied or mismatched grant never reaches the daemon',async()=>{
 await fixture(async(port,hits)=>{
  const apply=createOllamaResidency({port,localOnlyConfirmed:true,timeoutMs:2000});
  await assert.rejects(apply(model,{action:'load',keepAlive:'5m'},{decision:'deny',action:'load'},signal()),/residency denied/);
  await assert.rejects(apply(model,{action:'load',keepAlive:'5m'},allow('unload'),signal()),/residency denied/);
  await assert.rejects(apply(model,{action:'load',keepAlive:'5m'},{decision:'allow',action:'load',extra:true} as never,signal()),/invalid residency request/);
  assert.equal(hits().length,0);
 },()=>{throw Error('unexpected HTTP');});
});
test('load and unload use keep_alive only for an installed local model',async()=>{
 let resident=false;
 await fixture(async(port,hits)=>{
  const apply=createOllamaResidency({port,localOnlyConfirmed:true,timeoutMs:2000});
  const loaded=await apply(model,{action:'load',keepAlive:'5m'},allow('load'),signal());
  assert.deepEqual(loaded,{schemaVersion:'ollama-residency/v1',model,action:'load',keepAlive:'5m',request:'sent',generation:'none',resident:'observed'});
  assert.deepEqual(hits()[0],{path:'/api/tags',body:undefined});
  assert.deepEqual(hits()[1],{path:'/api/generate',body:{model,prompt:'',stream:false,keep_alive:'5m'}});
  assert.equal(hits()[2].path,'/api/ps');
  const pinned=await apply(model,{action:'load',keepAlive:'indefinite'},allow('load'),signal());
  assert.equal(pinned.resident,'observed');
  assert.equal((hits().at(-2)?.body as {keep_alive?:unknown}).keep_alive,-1);
  const removed=await apply(model,{action:'unload'},allow('unload'),signal());
  assert.deepEqual(removed,{schemaVersion:'ollama-residency/v1',model,action:'unload',keepAlive:'0',request:'sent',generation:'none',resident:'absent'});
  assert.equal(hits().some(hit=>(hit.body as {keep_alive?:unknown}|undefined)?.keep_alive===0),true);
  assert.ok(hits().every(hit=>hit.path==='/api/tags'||hit.path==='/api/ps'||hit.path==='/api/generate'));
 },(path,body)=>{
  if(path==='/api/tags')return {body:{models:[listed]}};
  if(path==='/api/ps')return {body:{models:resident?[{name:model}]:[]}};
  resident=(body as {keep_alive?:unknown}).keep_alive!==0;return {body:idle};
 });
});
test('unload of a model that is not resident does not load it',async()=>{
 let resident=true;
 await fixture(async(port,hits)=>{
  const apply=createOllamaResidency({port,localOnlyConfirmed:true,timeoutMs:2000});
  resident=false;
  const skipped=await apply(model,{action:'unload'},allow('unload'),signal());
  assert.equal(skipped.request,'skipped');
  assert.deepEqual(hits().map(hit=>hit.path),['/api/tags','/api/ps']);
 },path=>{
  if(path==='/api/tags')return {body:{models:[listed]}};
  if(path==='/api/ps')return {body:{models:resident?[{name:model}]:[]}};
  return {body:idle};
 });
});
test('missing, cloud, duplicate and text-producing requests do not become a successful residency change',async()=>{
 await fixture(async(port,hits)=>{
  const apply=createOllamaResidency({port,localOnlyConfirmed:true,timeoutMs:2000});
  await assert.rejects(apply('missing:latest',{action:'load',keepAlive:'30m'},allow('load'),signal()),/model not installed/);
  assert.deepEqual(hits().map(hit=>hit.path),['/api/tags']);
 },()=>({body:{models:[listed]}}));
 await fixture(async(port,hits)=>{
  const apply=createOllamaResidency({port,localOnlyConfirmed:true,timeoutMs:2000});
  await assert.rejects(apply('fixture:cloud',{action:'load',keepAlive:'1h'},allow('load'),signal()),/cloud residency refused/);
  await assert.rejects(apply(model,{action:'load',keepAlive:'1h'},allow('load'),signal()),/cloud residency refused/);
  assert.equal(hits().length,1);assert.equal(hits()[0].path,'/api/tags');
 },()=>({body:{models:[{name:model,model,remote_host:'cloud.example'}]}}));
 await fixture(async(port,hits)=>{
  const apply=createOllamaResidency({port,localOnlyConfirmed:true,timeoutMs:2000});
  await assert.rejects(apply(model,{action:'load',keepAlive:'5m'},allow('load'),signal()),/duplicate model identity/);
  assert.deepEqual(hits().map(hit=>hit.path),['/api/tags']);
 },()=>({body:{models:[listed,listed]}}));
 await fixture(async(port,hits)=>{
  const apply=createOllamaResidency({port,localOnlyConfirmed:true,timeoutMs:2000});
  await assert.rejects(apply(model,{action:'load',keepAlive:'5m'},allow('load'),signal()),/residency produced text/);
  assert.deepEqual(hits().map(hit=>hit.path),['/api/tags','/api/generate']);
 },path=>path==='/api/generate'?{body:{model,response:'hello',done:true}}:{body:{models:[listed]}});
});
test('an unreadable process list is not reported as resident or absent',async()=>{
 await fixture(async port=>{
  const apply=createOllamaResidency({port,localOnlyConfirmed:true,timeoutMs:2000});
  const result=await apply(model,{action:'load',keepAlive:'30m'},allow('load'),signal());
  assert.equal(result.resident,'unknown');assert.equal(result.generation,'none');
 },path=>{
  if(path==='/api/tags')return {body:{models:[listed]}};
  if(path==='/api/generate')return {body:idle};
  return {body:{models:[{name:model},{name:model}]}};
 });
});
test('cloud activation is a distinct refused offer and a pre-aborted request makes no call',async()=>{
 assert.deepEqual(classifyOllamaActivation({name:model,remoteHint:false}),{scope:'local',protocol:'ollama-http',activation:'attach'});
 assert.deepEqual(classifyOllamaActivation({name:'fixture:cloud',remoteHint:false}),{scope:'cloud',protocol:'ollama-cloud',activation:'refused',reason:'distinct_policy_required'});
 assert.equal(classifyOllamaActivation({name:model,remoteHint:true}).activation,'refused');
 assert.throws(()=>createOllamaResidency({localOnlyConfirmed:false as true}));
 await fixture(async(port,hits)=>{
  const aborted=new AbortController();aborted.abort();
  await assert.rejects(createOllamaResidency({port,localOnlyConfirmed:true})(model,{action:'unload'},allow('unload'),aborted.signal),/residency aborted/);
  assert.equal(hits().length,0);
 },()=>{throw Error('unexpected HTTP');});
});
