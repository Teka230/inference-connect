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
async function fixture(chat:(res:ServerResponse,body:unknown)=>void,fn:(port:number,hits:()=>number)=>Promise<void>,opts:{missing?:boolean;remote?:boolean;embedding?:boolean;thinking?:unknown;thinkingFlag?:boolean;modelInfo?:unknown}={}){
 let hits=0;const server=createServer((r,s)=>{
  if(r.url==='/api/tags'){s.setHeader('content-type','application/json');s.end(JSON.stringify({models:opts.missing?[]:[{name:model,model,...(opts.remote?{remote_host:'cloud.example'}:{})}]}));return;}
  if(r.url==='/api/show'){r.resume();s.setHeader('content-type','application/json');s.end(JSON.stringify({capabilities:opts.embedding?['embedding']:['completion',...(opts.thinkingFlag?['thinking']:[])],...(opts.thinking!==undefined?{thinking:opts.thinking}:{}),...(opts.modelInfo!==undefined?{model_info:opts.modelInfo}:{})}));return;}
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
  assert.deepEqual((await p.discovery.inspect(signal())).capabilityIds,['input.text','output.text','execution.streaming','output.json','output.json_schema']);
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

test('Ollama exact reasoning value and mixed thinking/text reach application separately with usage',async()=>{
 const {createExecutionManager}=await import('../src/execution-manager.ts');let body:unknown;
 await fixture((res,b)=>{body=b;res.write(JSON.stringify({model,message:{role:'assistant',content:'Bon',thinking:'provider trace'},done:false})+'\n');res.end(JSON.stringify({model,message:{role:'assistant',content:'jour'},done:true,done_reason:'length',eval_count:17,prompt_eval_count:8,prompt_eval_cached_count:3,total_duration:900})+'\n');},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);
  const discovered=await c.ports.discovery.inspect(signal());assert.deepEqual(discovered.reasoningControls,{state:'known',values:['low','medium','high'],default:'medium'});assert.ok(discovered.capabilityIds.includes('model.reasoning_effort'));
  const m=createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'fixture-policy',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
  try{const r={...req,controls:{reasoning:'high'},requiredCapabilities:['model.reasoning_effort']};assert.equal((await m.start(r,a,signal())).state,'running');const events:Event[]=[];for await(const e of m.stream('r',signal()))events.push(e);
   assert.deepEqual(events.map(e=>e.kind),['reasoning_delta','text_delta','text_delta','completed']);assert.equal(events[0].kind==='reasoning_delta'&&events[0].text,'provider trace');assert.equal(events.filter(e=>e.kind==='text_delta').map(e=>e.text).join(''),'Bonjour');
   assert.equal((body as {think:unknown}).think,'high');assert.equal(hits(),1);assert.equal(m.status('r').servedModel,model);assert.deepEqual(m.status('r').generationResult,{servedModel:model,finishReason:'length',usage:{inputTokens:8,cachedInputTokens:3,outputTokens:17,totalDurationNs:900},reasoningTraceObserved:true});await m.release('r');
  }finally{await c.dispose();}
 },{thinking:{values:['low','medium','high'],default:'medium'},thinkingFlag:true});
});
test('unsupported exact values, absent and malformed metadata reject before chat',async()=>{
 for(const thinking of [{values:['low','medium','high'],default:'medium'},undefined,{values:[true,false],default:'bad'}])await fixture(res=>res.end(),async(port,hits)=>{
  const c=connector(port);const lease=await c.ports.activation.activate(a,signal());for(const value of [false,'extra-high'])await assert.rejects(c.ports.invocation.start({...req,controls:{reasoning:value}},signal()),/thinking control/);
  assert.equal(hits(),0);await c.ports.activation.release(lease.connectionRef);await c.dispose();
 },{thinking,thinkingFlag:true});
});
test('explicit boolean and provider default are distinct requests',async()=>{
 for(const value of [false,true,null]){
  let body:unknown;await fixture((res,b)=>{body=b;res.end(chunk('ok',true));},async(port,hits)=>{
   const c=connector(port);const lease=await c.ports.activation.activate(a,signal());await c.ports.invocation.start({...req,controls:{reasoning:value}},signal());await collect(c);
   assert.equal(Object.hasOwn(body as object,'think'),value!==null);if(value!==null)assert.equal((body as {think:unknown}).think,value);assert.equal(hits(),1);await c.ports.activation.release(lease.connectionRef);await c.dispose();
  },{thinking:{values:[true,false],default:true},thinkingFlag:true});
 }
});
test('explicit off with contradictory trace is rejected rather than silently accepted',async()=>{
 await fixture(res=>res.end(JSON.stringify({model,message:{role:'assistant',content:'answer',thinking:'unexpected'},done:true})+'\n'),async(port,hits)=>{
  const c=connector(port);await c.ports.activation.activate(a,signal());await assert.rejects(c.ports.invocation.start({...req,controls:{reasoning:false}},signal()),/despite exact off/);assert.equal(hits(),1);await c.dispose();
 },{thinking:{values:[true,false],default:true},thinkingFlag:true});
});

test('sampling controls and exact reasoning coexist through manager; receipt preserves requested values',async()=>{
 const {createExecutionManager}=await import('../src/execution-manager.ts');let body:unknown;
 await fixture((res,b)=>{body=b;res.end(chunk('ok',true));},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);
  const m=createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'fixture-policy',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
  const controls={reasoning:'high',temperature:0,seed:42,contextTokens:4096,maxOutputTokens:128,stopSequences:['END']};
  try{assert.equal((await m.start({...req,controls},a,signal())).state,'running');await m.pump('r',signal());assert.deepEqual(body,{model,messages:[{role:'user',content:req.prompt}],stream:true,think:'high',options:{temperature:0,seed:42,num_ctx:4096,num_predict:128,stop:['END']}});assert.deepEqual(m.status('r').requestedControls,controls);assert.equal(hits(),1);await m.release('r');}finally{await c.dispose();}
 },{thinking:{values:['low','high'],default:'low'},modelInfo:{'general.architecture':'fixture','fixture.context_length':8192}});
});
test('unsupported resource override and malformed controls never reach chat',async()=>{
 await fixture(res=>res.end(),async(port,hits)=>{const c=createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,limits:{maxContextTokens:4096,maxOutputTokens:512}});const lease=await c.ports.activation.activate(a,signal());
  for(const controls of [{contextTokens:8192},{maxOutputTokens:513},{maxOutputTokens:-1},{temperature:NaN},{num_gpu:1}])await assert.rejects(c.ports.invocation.start({...req,controls},signal()));assert.equal(hits(),0);await c.ports.activation.release(lease.connectionRef);await c.dispose();
 },{modelInfo:{'general.architecture':'fixture','fixture.context_length':8192}});
});

test('caller-owned conversation and system instruction arrive in order through manager',async()=>{
 const {createExecutionManager}=await import('../src/execution-manager.ts');let body:unknown;
 await fixture((res,b)=>{body=b;res.end(chunk('ok',true));},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);
  const m=createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'fixture-policy',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
  const conversation={system:'  Réponds en français.\n',history:[{role:'user' as const,content:'Première question'},{role:'assistant' as const,content:'Réponse précédente'}]};
  try{assert.equal((await m.start({...req,conversation,controls:{temperature:0}},a,signal())).state,'running');await m.pump('r',signal());assert.deepEqual(body,{model,messages:[{role:'system',content:conversation.system},...conversation.history,{role:'user',content:req.prompt}],stream:true,options:{temperature:0}});assert.equal(m.status('r').nativeSessionRef,null);assert.equal(hits(),1);await m.release('r');}finally{await c.dispose();}
 });
});
test('invalid history, sparse arrays, unknown fields and combined UTF-8 limit fail before chat',async()=>{
 await fixture(res=>res.end(),async(port,hits)=>{const c=connector(port);const lease=await c.ports.activation.activate(a,signal());
  const invalid=[{history:[{role:'assistant',content:'x'},{role:'user',content:'y'}]},{history:[{role:'user',content:'x'}]},{history:[{role:'user',content:'x'},{role:'tool',content:'y'}]},{history:Array(2)},{history:[{role:'user',content:'x'},{role:'assistant',content:'y',thinking:'hidden'}]},{system:' '},{system:'é'.repeat(131072)},{system:'x',sessionId:'s'}];
  for(const conversation of invalid)await assert.rejects(c.ports.invocation.start({...req,conversation},signal()),/invalid invocation/);
  assert.equal(hits(),0);await c.ports.activation.release(lease.connectionRef);await c.dispose();
 });
});
test('two caller-owned turns reuse a released connector without hidden history',async()=>{
 const bodies:unknown[]=[];await fixture((res,b)=>{bodies.push(b);res.end(chunk('ok',true));},async(port,hits)=>{
  const c=connector(port);const first=await c.ports.activation.activate(a,signal());await c.ports.invocation.start({...req,conversation:{system:'first'}},signal());await collect(c);await c.ports.activation.release(first.connectionRef);
  const second=await c.ports.activation.activate(a,signal());await c.ports.invocation.start({...req,id:'r2',prompt:'second'},signal());for await(const _ of c.ports.events.events('r2',2,signal())){}await c.ports.activation.release(second.connectionRef);await c.dispose();
  assert.deepEqual(bodies,[{model,messages:[{role:'system',content:'first'},{role:'user',content:req.prompt}],stream:true},{model,messages:[{role:'user',content:'second'}],stream:true}]);assert.equal(hits(),2);
 });
});
