import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type ServerResponse} from 'node:http';
import {createOllamaConnector} from '../src/ollama.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {initial,reduce} from '../src/lifecycle.ts';
import type {Activation,Invocation,Event} from '../src/contracts.ts';
const model='fixture:latest';const signal=()=>new AbortController().signal;
const a:Activation={schemaVersion:'activation/v1',id:'local',connectorId:'ollama',kind:'attach',transport:'http',protocol:'ollama-http',ownership:'borrowed',lifecycle:'one-shot'};
const req:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'ollama',activationId:'local',engineId:'ollama',modelId:model,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'hello; $(echo literal)',contextRefs:[],requiredCapabilities:['output.text'],use:{trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'}};
const chunk=(content:string,done:boolean,m=model)=>JSON.stringify({model:m,message:{role:'assistant',content},done})+'\n';
async function fixture(chat:(res:ServerResponse,body:unknown)=>void,fn:(port:number,hits:()=>number)=>Promise<void>,opts:{missing?:boolean;remote?:boolean;embedding?:boolean}={}){
 let hits=0;const server=createServer((r,s)=>{
  if(r.url==='/api/tags'){s.setHeader('content-type','application/json');s.end(JSON.stringify({models:opts.missing?[]:[{name:model,model,...(opts.remote?{remote_host:'cloud.example'}:{})}]}));return;}
  if(r.url==='/api/show'){r.resume();s.setHeader('content-type','application/json');s.end(JSON.stringify({capabilities:opts.embedding?['embedding']:['completion']}));return;}
  if(r.url==='/api/chat'){hits++;let b='';r.on('data',x=>b+=x);r.on('end',()=>{s.setHeader('content-type','application/x-ndjson');chat(s,JSON.parse(b));});return;}
  s.writeHead(404);s.end();
 });await new Promise<void>((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
 try{const addr=server.address();if(!addr||typeof addr==='string')throw Error('address');await fn(addr.port,()=>hits);}finally{await new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();});}
}
const connector=(port:number)=>createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
async function collect(c:ReturnType<typeof connector>,s=signal()){const events:Event[]=[];for await(const e of c.ports.events.events('r',2,s))events.push(e);return events;}
test('Ollama registered ports stream one explicit text request through lifecycle',async()=>{
 let body:unknown;await fixture((res,b)=>{body=b;res.write(chunk('Bon',false));res.end(chunk('jour',true));},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);const p=registry.get('ollama')!.ports;
  assert.equal(p.session,undefined);assert.equal(p.approval,undefined);assert.equal(p.control,undefined);
  assert.deepEqual((await p.discovery.inspect(signal())).capabilityIds,['input.text','output.text','execution.streaming']);
  const lease=await p.activation.activate(a,signal());assert.deepEqual(await p.invocation.start(req,signal()),{executionId:'r',nativeTurnRef:null});
  const events=await collect(c);assert.deepEqual(events.map(e=>e.kind),['text_delta','text_delta','completed']);assert.equal(events.filter(e=>e.kind==='text_delta').map(e=>e.text).join(''),'Bonjour');
  let state=initial('r');for(const [i,kind] of ['authorizing','started'].entries())state=reduce(state,{schemaVersion:'execution-event/v1',executionId:'r',seq:i+1,at:new Date().toISOString(),kind:kind as 'started'|'authorizing'});for(const e of events)state=reduce(state,e);assert.equal(state.state,'completed');
  assert.deepEqual(body,{model,messages:[{role:'user',content:req.prompt}],stream:true});assert.equal(hits(),1);await p.activation.release(lease.connectionRef);await c.dispose();
 });
});
test('discovery rejects missing, remote and noncompletion models before chat',async()=>{
 for(const opts of [{missing:true},{remote:true},{embedding:true}])await fixture((res)=>res.end(),async(port,hits)=>{const c=connector(port);await assert.rejects(c.ports.activation.activate(a,signal()));assert.equal(hits(),0);await c.dispose();},opts);
});
test('unsupported session, model, tools and context never trigger chat',async()=>{
 await fixture(res=>res.end(),async(port,hits)=>{const c=connector(port);const lease=await c.ports.activation.activate(a,signal());
 for(const bad of [{...req,binding:{...req.binding,modelId:'other:latest'}},{...req,binding:{...req.binding,sessionRef:'s'}},{...req,requiredCapabilities:['tool.function_call']},{...req,contextRefs:['f']}])await assert.rejects(c.ports.invocation.start(bad,signal()));
 assert.equal(hits(),0);await c.ports.activation.release(lease.connectionRef);await c.dispose();});
});
test('truncated stream is ambiguous and never emits completed or retries',async()=>{
 await fixture(res=>res.end(chunk('partial',false)),async(port,hits)=>{const c=connector(port);const lease=await c.ports.activation.activate(a,signal());await c.ports.invocation.start(req,signal());const seen:Event[]=[];await assert.rejects(async()=>{for await(const e of c.ports.events.events('r',2,signal()))seen.push(e);});assert.deepEqual(seen.map(e=>e.kind),['text_delta']);await assert.rejects(c.ports.invocation.start(req,signal()));await assert.rejects(c.ports.activation.release(lease.connectionRef));assert.equal(hits(),1);await c.dispose();});
});
test('wrong model acknowledgment is rejected; borrowed daemon remains untouched',async()=>{
 await fixture(res=>res.end(chunk('wrong',true,'other:latest')),async(port,hits)=>{const c=connector(port);await c.ports.activation.activate(a,signal());await assert.rejects(c.ports.invocation.start(req,signal()));await assert.rejects(c.ports.invocation.start(req,signal()));assert.equal(hits(),1);await c.dispose();});
});
test('aborting consumption does not claim remote cancellation',async()=>{
 await fixture(res=>{res.write(chunk('partial',false));},async(port,hits)=>{const c=connector(port);await c.ports.activation.activate(a,signal());await c.ports.invocation.start(req,signal());const ac=new AbortController();const it=c.ports.events.events('r',2,ac.signal)[Symbol.asyncIterator]();assert.equal((await it.next()).value?.kind,'text_delta');ac.abort();await assert.rejects(it.next());assert.equal(hits(),1);await c.dispose();});
});

test('Ollama through Execution Manager delivers text and terminal event to application',async()=>{
 const {createExecutionManager}=await import('../src/execution-manager.ts');
 await fixture(res=>{res.write(chunk('Bon',false));res.end(chunk('jour',true));},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);
  const m=createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'fixture-policy',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
  try{
   assert.equal((await m.start(req,a,signal())).state,'running');const events:Event[]=[];
   for await(const e of m.stream('r',signal()))events.push(e);
   assert.deepEqual(events.map(e=>e.kind),['text_delta','text_delta','completed']);assert.equal(events.filter(e=>e.kind==='text_delta').map(e=>e.text).join(''),'Bonjour');
   assert.equal(m.status('r').state,'completed');assert.equal(hits(),1);await m.release('r');
  }finally{await c.dispose();}
 });
});
test('abandoning manager stream marks remote state unknown and prevents second start',async()=>{
 const {createExecutionManager}=await import('../src/execution-manager.ts');
 await fixture(res=>{res.write(chunk('partial',false));},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);
  const m=createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'fixture-policy',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
  try{
   await m.start(req,a,signal());for await(const e of m.stream('r',signal())){assert.equal(e.kind,'text_delta');break;}
   assert.equal(m.status('r').state,'disconnected');await assert.rejects(m.start(req,a,signal()));assert.equal(hits(),1);
  }finally{await c.dispose();}
 });
});
