import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {createJsonRpc,RpcRemoteError} from '../src/jsonrpc.ts';
import {createCodexAppServerConnector,type CodexAppServerConfig} from '../src/codex-app-server.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import type {Activation,Event,Invocation} from '../src/contracts.ts';
const model='gpt-5.4';
const signal=()=>new AbortController().signal;
const activation:Activation={schemaVersion:'activation/v1',id:'local',connectorId:'codex-app-server',kind:'attach',transport:'stdio',protocol:'codex-app-server',ownership:'borrowed',lifecycle:'one-shot'};
const req:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'codex-app-server',activationId:'local',engineId:'codex',modelId:model,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'hello; $(echo literal)',contextRefs:[],requiredCapabilities:['output.text','execution.streaming'],use:{trigger:'user',execution:'interactive',authentication:'native',billing:'subscription',integration:'personal',distribution:'private',purpose:'agent-task'}};
type Rpc=ReturnType<typeof createJsonRpc>;
type Fixture={client:ReturnType<typeof createCodexAppServerConnector>;server:Rpc;trace:string[];calls:{method:string;params:unknown}[]};
function pair(onTurn?:(rpc:Rpc)=>void,initialize?:()=>unknown,threadResult?:()=>unknown):Fixture{
 const c2s=new PassThrough(),s2c=new PassThrough();const trace:string[]=[];const calls:{method:string;params:unknown}[]=[];const box:{rpc?:Rpc}={};
 const server=createJsonRpc(c2s,s2c,{timeoutMs:10000,onNotification(method,params){trace.push('n:'+method);calls.push({method,params});},onRequest(method,params){
  trace.push('q:'+method);calls.push({method,params});
  if(method==='initialize')return (initialize??(()=>({userAgent:'fixture/0',platformFamily:'test',platformOs:'test'})))();
  if(method==='thread/start'){if(threadResult)return threadResult();box.rpc?.notify('thread/started',{thread:{id:'thr_1'}});return {thread:{id:'thr_1',sessionId:'thr_1',preview:'',ephemeral:false,modelProvider:'openai',createdAt:1}};}
  if(method==='turn/start'){onTurn?.(server);return {turn:{id:'turn_1',status:'inProgress',items:[],error:null}};}
  throw Error('unexpected method');
 }});
 box.rpc=server;
 const client=createCodexAppServerConnector({activationId:'local',model,streams:{input:s2c,output:c2s},localOnlyConfirmed:true,timeoutMs:10000});
 return {client,server,trace,calls};
}
async function withFixture(fn:(fx:Fixture)=>Promise<void>,onTurn?:(rpc:Rpc)=>void,initialize?:()=>unknown,threadResult?:()=>unknown){
 const fx=pair(onTurn,initialize,threadResult);try{await fn(fx);}finally{await fx.client.dispose();fx.server.close();}
}
function manager(client:Fixture['client']){
 const registry=createConnectorRegistry();registry.register(client);
 return createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'fixture-policy',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
}
async function collect(m:ReturnType<typeof manager>,stop=signal()){const out:Event[]=[];for await(const e of m.stream('r',stop))out.push(e);return out;}
const handshake=['q:initialize','n:initialized','q:thread/start','q:turn/start'];
test('Codex fixture handshake streams text without launching a process',{timeout:15000},async()=>{
 await withFixture(async fx=>{
  const registry=createConnectorRegistry();registry.register(fx.client);const ports=registry.get('codex-app-server')!.ports;
  assert.equal(ports.control,undefined);assert.equal(ports.session,undefined);assert.equal(typeof ports.approval?.decide,'function');
  assert.deepEqual((await ports.discovery.inspect(signal())).capabilityIds,['input.text','output.text','execution.streaming']);
  assert.deepEqual(fx.trace,[]);
  const m=manager(fx.client);const started=await m.start(req,activation,signal());
  assert.equal(started.state,'running');assert.equal(started.nativeTurnRef,'turn_1');assert.equal(started.nativeSessionRef,'thr_1');
  const events=await collect(m);
  assert.deepEqual(events.map(e=>e.kind),['reasoning_delta','text_delta','text_delta','completed']);
  assert.equal(events.filter(e=>e.kind==='text_delta').map(e=>e.text).join(''),'Bonjour');
  assert.equal(events.some(e=>e.kind==='text_delta'&&e.text.includes('HIDDEN')),false);
  const done=events.at(-1);assert.equal(done?.kind,'completed');if(done?.kind==='completed'){assert.equal(done.result?.servedModel,model);assert.equal(done.result?.finishReason,'completed');assert.equal(done.result?.reasoningTraceObserved,true);assert.deepEqual(done.result?.usage,{});}
  assert.deepEqual(fx.trace,handshake);
  assert.deepEqual(fx.calls[0]?.params,{clientInfo:{name:'inference-connect',title:'Inference Connect',version:'0.1.0-alpha.0'}});
  assert.deepEqual(fx.calls.find(c=>c.method==='thread/start')?.params,{model});
  assert.deepEqual(fx.calls.find(c=>c.method==='turn/start')?.params,{threadId:'thr_1',input:[{type:'text',text:req.prompt}]});
  assert.equal(JSON.stringify(fx.calls).includes('approvalPolicy'),false);
  assert.equal(JSON.stringify(fx.calls).includes('sandbox'),false);
  assert.equal(JSON.stringify(fx.calls).includes('experimentalApi'),false);
  const receipt=m.status('r');assert.equal(receipt.state,'completed');assert.equal(receipt.generationResult?.reasoningTraceObserved,true);
  await m.release('r');
  const again=await m.start({...req,id:'r2',binding:{...req.binding,id:'b2'}},activation,signal());
  assert.equal(again.state,'failed');assert.equal(again.nativeTurnRef,null);assert.deepEqual(fx.trace,handshake);
 },rpc=>{
  rpc.notify('turn/started',{turn:{id:'turn_1',status:'inProgress',items:[],error:null}});
  rpc.notify('item/reasoning/textDelta',{itemId:'item_r',delta:'think'});
  rpc.notify('item/agentMessage/delta',{itemId:'item_1',delta:'Bon'});
  rpc.notify('item/agentMessage/delta',{itemId:'item_1',delta:'jour'});
  rpc.notify('turn/completed',{turn:{id:'turn_1',status:'completed',items:[{type:'agentMessage',text:'HIDDEN'}],error:null}});
 });
});
test('command approval stays pending until the host accepts for this call only',{timeout:15000},async()=>{
 const stop=signal();let answered=false;let body:unknown;let decision=Promise.resolve(undefined as unknown);
 await withFixture(async fx=>{
  const m=manager(fx.client);assert.equal((await m.start(req,activation,stop)).state,'running');
  const first=await collect(m,stop);assert.deepEqual(first.map(e=>e.kind),['text_delta','approval_required']);
  const approval=first[1];assert.equal(approval?.kind,'approval_required');
  if(approval?.kind==='approval_required'){assert.equal(approval.approval.description,'git status');assert.deepEqual(approval.approval.options,['approve','reject']);assert.equal(approval.approval.id,'item_cmd');}
  assert.equal(answered,false);
  await m.decide('r','item_cmd','approve',stop);body=await decision;
  const second=await collect(m,stop);
  assert.deepEqual(second.map(e=>e.kind),['approval_decided','text_delta','completed']);
  assert.equal(second[0]?.kind,'approval_decided');if(second[0]?.kind==='approval_decided')assert.equal(second[0].decision,'approve');
  assert.equal(first.concat(second).filter(e=>e.kind==='text_delta').map(e=>e.text).join(''),'Bonjour');
  assert.deepEqual(body,{decision:'accept'});assert.equal(JSON.stringify(body).includes('acceptForSession'),false);
  assert.equal(m.status('r').state,'completed');assert.deepEqual(fx.trace,handshake);
 },rpc=>{
  rpc.notify('item/agentMessage/delta',{itemId:'item_1',delta:'Bon'});
  const pending=rpc.request('item/commandExecution/requestApproval',{itemId:'item_cmd',threadId:'thr_1',turnId:'turn_1',command:'git status',availableDecisions:['accept','cancel']},stop).then(value=>{answered=true;rpc.notify('serverRequest/resolved',{threadId:'thr_1',requestId:'req_1'});rpc.notify('item/agentMessage/delta',{itemId:'item_1',delta:'jour'});rpc.notify('turn/completed',{turn:{id:'turn_1',status:'completed',items:[],error:null}});return value;});
  void pending.catch(()=>{});decision=pending;
 });
});
test('file-change denial is a decline and an interruption is cancellation',{timeout:15000},async()=>{
 const stop=signal();let body:unknown;let decision=Promise.resolve(undefined as unknown);
 await withFixture(async fx=>{
  const m=manager(fx.client);await m.start(req,activation,stop);const first=await collect(m,stop);
  assert.equal(first.at(-1)?.kind,'approval_required');
  if(first.at(-1)?.kind==='approval_required')assert.equal(first.at(-1)?.approval.description,'/tmp/workspace');
  await m.decide('r','item_file','reject',stop);body=await decision;const second=await collect(m,stop);
  assert.deepEqual(second.map(e=>e.kind),['approval_decided','cancelled']);
  assert.equal(second[0]?.kind,'approval_decided');if(second[0]?.kind==='approval_decided')assert.equal(second[0].decision,'reject');
  assert.deepEqual(body,{decision:'decline'});assert.equal(m.status('r').state,'cancelled');assert.deepEqual(fx.trace,handshake);
 },rpc=>{
  const pending=rpc.request('item/fileChange/requestApproval',{itemId:'item_file',threadId:'thr_1',turnId:'turn_1',grantRoot:'/tmp/workspace',reason:'edit'},stop).then(value=>{rpc.notify('turn/completed',{turn:{id:'turn_1',status:'interrupted',items:[],error:null}});return value;});
  void pending.catch(()=>{});decision=pending;
 });
});
test('unknown server traffic fails closed and is never approved',{timeout:15000},async()=>{
 await withFixture(async fx=>{await assert.rejects(fx.client.ports.activation.activate(activation,signal()).then(()=>fx.client.ports.invocation.start(req,signal())),/unsupported Codex notification/);assert.deepEqual(fx.trace,handshake);await assert.rejects(fx.client.ports.invocation.start(req,signal()));assert.deepEqual(fx.trace,handshake);},rpc=>{rpc.notify('item/commandExecution/outputDelta',{delta:'secret'});});
 let commandVerdict=Promise.resolve('pending');
 await withFixture(async fx=>{const stop=signal();await fx.client.ports.activation.activate(activation,stop);await assert.rejects(fx.client.ports.invocation.start(req,stop),/unsupported Codex request/);assert.equal(await commandVerdict,'refused');},rpc=>{commandVerdict=rpc.request('command/exec',{argv:['ls']},signal()).then(()=>'accepted',e=>e instanceof RpcRemoteError?'refused':'other');});
 let approvalVerdict=Promise.resolve('pending');
 await withFixture(async fx=>{const stop=signal();await fx.client.ports.activation.activate(activation,stop);await assert.rejects(fx.client.ports.invocation.start(req,stop),/invalid Codex approval/);assert.equal(await approvalVerdict,'refused');},rpc=>{approvalVerdict=rpc.request('item/commandExecution/requestApproval',{itemId:'item_x',threadId:'thr_1',turnId:'turn_1',command:'ls',unexpectedApprovalField:[]},signal()).then(()=>'accepted',e=>e instanceof RpcRemoteError?'refused':'other');});
});
test('session, workspace, tools, images and controls never open a thread',{timeout:15000},async()=>{
 await withFixture(async fx=>{
  const stop=signal();await fx.client.ports.activation.activate(activation,stop);
  const bad:Invocation[]=[
   {...req,binding:{...req.binding,sessionRef:'thr_old'}},
   {...req,binding:{...req.binding,workspaceRef:'/tmp'}},
   {...req,binding:{...req.binding,accountRef:'acct'}},
   {...req,binding:{...req.binding,modelId:'other-model'}},
   {...req,binding:{...req.binding,engineId:'ollama'}},
   {...req,use:{...req.use,purpose:'model-inference'}},
   {...req,use:{...req.use,authentication:'none'}},
   {...req,contextRefs:['file']},{...req,requiredCapabilities:['tool.function_call'],tools:[{name:'echo',description:'Echo.',parameters:{type:'object',properties:{}}}]},{...req,requiredCapabilities:['input.image']},
   {...req,controls:{temperature:0}},{...req,conversation:{system:'stay'}},{...req,outputFormat:{kind:'json'}},{...req,generation:{mode:'raw'}},{...req,embedding:{}},
   {...req,prompt:'has\0nul'},{...req,prompt:'x'.repeat(32769)}
  ];
  await assert.rejects(fx.client.ports.invocation.start({...req,requiredCapabilities:['tool.function_call']},stop),/invalid invocation/);
  for(const attempt of bad)await assert.rejects(fx.client.ports.invocation.start(attempt,stop),/unsupported Codex invocation/);
  await new Promise(r=>setImmediate(r));assert.deepEqual(fx.trace,['q:initialize','n:initialized']);
 });
});
test('failed turns stay failed and an unobserved turn cannot be released',{timeout:15000},async()=>{
 await withFixture(async fx=>{
  await fx.client.ports.activation.activate(activation,signal());const lease=await fx.client.ports.activation.activate(activation,signal()).catch(()=>null);
  assert.equal(lease,null);
 },()=>{});
 await withFixture(async fx=>{
  const stop=signal();const lease=await fx.client.ports.activation.activate(activation,stop);
  assert.deepEqual(await fx.client.ports.invocation.start(req,stop),{executionId:'r',nativeSessionRef:'thr_1',nativeTurnRef:'turn_1'});
  await assert.rejects(fx.client.ports.activation.release(lease.connectionRef),/unconfirmed/);
  const events:Event[]=[];for await(const e of fx.client.ports.events.events('r',2,stop))events.push(e);
  assert.deepEqual(events.map(e=>e.kind),['failed']);assert.equal('result' in (events[0]??{}),false);
  await fx.client.ports.activation.release(lease.connectionRef);
 },rpc=>{rpc.notify('turn/completed',{turn:{id:'turn_1',status:'failed',error:{message:'context window'}}});});
 await withFixture(async fx=>{
  await fx.client.ports.activation.activate(activation,signal());
  await assert.rejects(fx.client.ports.invocation.start(req,signal()),/invalid Codex thread/);
  assert.deepEqual(fx.trace,['q:initialize','n:initialized','q:thread/start']);
 },undefined,undefined,()=>({thread:{id:'thr_1',unexpectedField:'none'}}));
});
test('events wait for deltas that arrive after the turn acknowledgment',{timeout:15000},async()=>{
 let peer:Rpc|undefined;
 await withFixture(async fx=>{
  const stop=signal();await fx.client.ports.activation.activate(activation,stop);
  assert.deepEqual(await fx.client.ports.invocation.start(req,stop),{executionId:'r',nativeSessionRef:'thr_1',nativeTurnRef:'turn_1'});
  const iter=fx.client.ports.events.events('r',2,stop)[Symbol.asyncIterator]();const first=iter.next();
  peer?.notify('item/agentMessage/delta',{itemId:'item_1',delta:'later'});
  peer?.notify('turn/completed',{turn:{id:'turn_1',status:'completed',items:[],error:null}});
  assert.equal((await first).value?.kind,'text_delta');assert.equal((await first).value?.text,'later');
  const done=await iter.next();assert.equal(done.value?.kind,'completed');assert.equal((await iter.next()).done,true);
 },rpc=>{peer=rpc;});
});
test('aborted activation and a non-object initialize send no thread request',{timeout:15000},async()=>{
 const bare=new PassThrough();const other=new PassThrough();
 assert.throws(()=>createCodexAppServerConnector({activationId:'local',model,streams:{input:bare,output:other},localOnlyConfirmed:false as true,timeoutMs:1000} as CodexAppServerConfig),/invalid Codex config/);
 bare.destroy();other.destroy();
 await withFixture(async fx=>{const stop=new AbortController();stop.abort();await assert.rejects(fx.client.ports.activation.activate(activation,stop.signal),/Codex activation rejected/);assert.deepEqual(fx.trace,[]);});
 await withFixture(async fx=>{await assert.rejects(fx.client.ports.activation.activate(activation,signal()),/invalid Codex initialize result/);assert.deepEqual(fx.trace,['q:initialize']);},undefined,()=>[]);
});
