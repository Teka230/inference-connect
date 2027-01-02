import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {createAcpConnector} from '../src/acp.ts';
import {createJsonRpc,RpcRemoteError} from '../src/jsonrpc.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import type {Activation,Event,Invocation,UsagePolicy} from '../src/contracts.ts';
const use={trigger:'user',execution:'interactive',authentication:'native',billing:'local',integration:'personal',distribution:'private',purpose:'agent-task'} as const;
const policy:UsagePolicy={schemaVersion:'usage-policy/v1',id:'p',bindingFingerprint:'fixture',context:use,decision:'allowed',source:'https://example.invalid/policy',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]};
const activation:Activation={schemaVersion:'activation/v1',id:'local',connectorId:'acp',kind:'attach',transport:'stdio',protocol:'acp',ownership:'borrowed',lifecycle:'one-shot'};
const png={mimeType:'image/png' as const,dataBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII='};
const signal=()=>new AbortController().signal;
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
type Rpc=ReturnType<typeof createJsonRpc>;
type Hooks={initialize?:()=>unknown;session?:()=>unknown;onPrompt?:(rpc:Rpc)=>void};
function invocation(id='r'):Invocation{
 return {schemaVersion:'invocation/v1',id,binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'acp',activationId:'local',engineId:'acp',modelId:null,accountRef:null,profileRef:'local',workspaceRef:'/tmp/workspace',sessionRef:null,fingerprint:'fixture'},prompt:'Say hello',contextRefs:[],requiredCapabilities:['output.text'],use};
}
function update(sessionUpdate:string,fields:Record<string,unknown>){return {sessionId:'sess_1',update:{sessionUpdate,...fields}};}
function idle(stopReason:string,background:unknown[]=[]){return update('state_update',{state:'idle',stopReason,background});}
function open(hooks:Hooks={}){
 const c2s=new PassThrough(),s2c=new PassThrough(),calls:{method:string;params:unknown}[]=[];
 const server=createJsonRpc(c2s,s2c,{onRequest(method,params){
  calls.push({method,params});
  if(method==='initialize')return hooks.initialize?hooks.initialize():{protocolVersion:2,info:{name:'fixture',version:'0'},capabilities:{session:{systemPrompt:true}}};
  if(method==='session/new')return hooks.session?hooks.session():{sessionId:'sess_1'};
  if(method==='session/prompt'){hooks.onPrompt?.(server);return {messageId:'msg_1'};}
  throw Error('unexpected '+method);
 },timeoutMs:10000});
 const connector=createAcpConnector({activationId:'local',streams:{input:s2c,output:c2s},localOnlyConfirmed:true,timeoutMs:10000});
 return {connector,server,calls,async close(){await connector.dispose();server.close();}};
}
function manager(connector:ReturnType<typeof createAcpConnector>){
 const registry=createConnectorRegistry();registry.register(connector);
 return createExecutionManager(registry,async()=>policy);
}
function speak(rpc:Rpc){
 rpc.notify('session/update',{sessionId:'sess_1',_meta:null,update:{sessionUpdate:'user_message_chunk',messageId:'msg_1',content:{type:'text',text:'ECHO'}}});
 rpc.notify('session/update',update('agent_thought_chunk',{messageId:'th_1',content:{type:'text',text:'think'}}));
 rpc.notify('session/update',update('agent_message_chunk',{messageId:'am_1',content:{type:'text',text:'Bon',_meta:{ignored:true}}}));
 rpc.notify('session/update',update('agent_message_chunk',{messageId:'am_2',content:{type:'text',text:'jour'}}));
 rpc.notify('session/update',update('state_update',{state:'running'}));
 rpc.notify('session/update',update('state_update',{state:'requires_action'}));
 rpc.notify('session/update',idle('end_turn'));
}
test('ACP fixture relays one session and ignores the user echo',{timeout:15000},async()=>{
 const env=open({onPrompt:speak});
 try{
  const found=await env.connector.ports.discovery.inspect(signal());
  assert.deepEqual(found.capabilityIds,['input.text','output.text','execution.streaming']);
  assert.deepEqual([...found.descriptor.ports],['discovery','activation','invocation','events','approval']);
  const m=manager(env.connector);
  assert.equal((await m.start(invocation(),activation,signal())).nativeTurnRef,'msg_1');
  const seen:Event[]=[];
  for await(const event of m.stream('r',signal()))seen.push(event);
  assert.deepEqual(seen.map(event=>event.kind),['reasoning_delta','text_delta','text_delta','completed']);
  assert.equal(seen[0]?.kind,'reasoning_delta');if(seen[0]?.kind==='reasoning_delta')assert.equal(seen[0].text,'think');
  const text=seen.flatMap(event=>event.kind==='text_delta'?[event.text]:[]);
  assert.deepEqual(text,['Bon','jour']);
  assert.equal(text.join('').includes('ECHO'),false);
  const last=seen.at(-1);assert.equal(last?.kind,'completed');
  if(last?.kind==='completed'){assert.equal(last.nativeRef,'msg_1');assert.equal(last.result?.servedModel,'acp-session');assert.equal(last.result?.finishReason,'end_turn');assert.equal(last.result?.reasoningTraceObserved,true);assert.deepEqual(last.result?.usage,{});}
  const done=m.status('r');
  assert.equal(done.state,'completed');assert.equal(done.nativeSessionRef,'sess_1');assert.equal(done.requestedModel,null);assert.equal(done.servedModel,'acp-session');
  assert.deepEqual(env.calls.map(call=>call.method),['initialize','session/new','session/prompt']);
  assert.deepEqual(env.calls[0]?.params,{protocolVersion:2,capabilities:{},info:{name:'inference-connect',title:'Inference Connect',version:'0.1.0-alpha.0'}});
  assert.deepEqual(env.calls[1]?.params,{cwd:'/tmp/workspace'});
  assert.deepEqual(env.calls[2]?.params,{sessionId:'sess_1',prompt:[{type:'text',text:'Say hello'}]});
  await m.release('r');
  const again=await m.start(invocation('r2'),activation,signal());
  assert.equal(again.state,'failed');assert.equal(again.nativeTurnRef,null);
  assert.deepEqual(env.calls.map(call=>call.method),['initialize','session/new','session/prompt']);
 }finally{await env.close();}
});
test('host approval selects only the allow once option',{timeout:15000},async()=>{
 let outcome:unknown='pending';
 const env=open({onPrompt(rpc){void rpc.request('session/request_permission',{sessionId:'sess_1',title:'Run the check',description:'**not copied**',options:[{optionId:'allow-always',name:'Always',kind:'allow_always'},{optionId:'allow-1',name:'Once',kind:'allow_once'},{optionId:'reject-1',name:'No',kind:'reject_once'}]},signal()).then(value=>{outcome=value;rpc.notify('session/update',idle('end_turn'));});}});
 try{
  const m=manager(env.connector);await m.start(invocation(),activation,signal());
  const first:Event[]=[];for await(const event of m.stream('r',signal()))first.push(event);
  const approval=first.at(-1);assert.equal(outcome,'pending');assert.equal(approval?.kind,'approval_required');
  if(approval?.kind==='approval_required'){assert.equal(approval.approval.id,'1');assert.equal(approval.approval.description,'Run the check');assert.deepEqual(approval.approval.options,['approve','reject']);await m.decide('r',approval.approval.id,'approve',signal());}
  const second:Event[]=[];for await(const event of m.stream('r',signal()))second.push(event);
  assert.equal(second[0]?.kind,'approval_decided');if(second[0]?.kind==='approval_decided')assert.equal(second[0].decision,'approve');
  assert.equal(second.at(-1)?.kind,'completed');
  assert.deepEqual(outcome,{outcome:{outcome:'selected',optionId:'allow-1'}});
 }finally{await env.close();}
});
test('host rejection selects only the reject once option',{timeout:15000},async()=>{
 let outcome:unknown='pending';
 const env=open({onPrompt(rpc){void rpc.request('session/request_permission',{sessionId:'sess_1',title:'Run the check',options:[{optionId:'allow-1',name:'Once',kind:'allow_once'},{optionId:'reject-always',name:'Never',kind:'reject_always'},{optionId:'reject-1',name:'No',kind:'reject_once'}]},signal()).then(value=>{outcome=value;rpc.notify('session/update',idle('cancelled'));});}});
 try{
  const m=manager(env.connector);await m.start(invocation(),activation,signal());
  const first:Event[]=[];for await(const event of m.stream('r',signal()))first.push(event);
  const approval=first.at(-1);assert.equal(approval?.kind,'approval_required');
  if(approval?.kind==='approval_required')await m.decide('r',approval.approval.id,'reject',signal());
  const second:Event[]=[];for await(const event of m.stream('r',signal()))second.push(event);
  assert.equal(second[0]?.kind,'approval_decided');if(second[0]?.kind==='approval_decided')assert.equal(second[0].decision,'reject');
  assert.equal(second.at(-1)?.kind,'cancelled');assert.equal(m.status('r').state,'cancelled');
  assert.deepEqual(outcome,{outcome:{outcome:'selected',optionId:'reject-1'}});
 }finally{await env.close();}
});
test('unsupported ACP activity fails closed without a selected outcome',{timeout:15000},async()=>{
 const scenarios:[string,RegExp,(rpc:Rpc,verdict:{value:string})=>void][]=[
  ['tool',/unsupported ACP update/,(rpc)=>rpc.notify('session/update',update('tool_call_update',{toolCallId:'t1'}))],
  ['replacement',/ACP message replacement/,(rpc)=>{rpc.notify('session/update',update('agent_message',{messageId:'am',content:[{type:'text',text:'Hello'}]}));rpc.notify('session/update',update('agent_message',{messageId:'am',content:[{type:'text',text:'Again'}]}));}],
  ['cancel',/unsupported ACP notification/,(rpc)=>rpc.notify('$/cancel_request',{sessionId:'sess_1'})],
  ['fs',/unsupported ACP request/,(rpc,verdict)=>{void rpc.request('fs/read_text_file',{path:'/tmp/x'},signal()).then(()=>{verdict.value='selected';},error=>{verdict.value=error instanceof RpcRemoteError?'refused':'other';});}],
  ['subject',/invalid ACP approval/,(rpc,verdict)=>{void rpc.request('session/request_permission',{sessionId:'sess_1',title:'Run',subject:{type:'tool'},options:[{optionId:'allow-1',name:'Once',kind:'allow_once'},{optionId:'reject-1',name:'No',kind:'reject_once'}]},signal()).then(()=>{verdict.value='selected';},error=>{verdict.value=error instanceof RpcRemoteError?'refused':'other';});}],
  ['kind',/invalid ACP approval/,(rpc,verdict)=>{void rpc.request('session/request_permission',{sessionId:'sess_1',title:'Run',options:[{optionId:'x',name:'Custom',kind:'custom'}]},signal()).then(()=>{verdict.value='selected';},error=>{verdict.value=error instanceof RpcRemoteError?'refused':'other';});}],
 ];
 for(const [name,message,fire] of scenarios){
  const verdict={value:'pending'};const env=open({onPrompt(rpc){fire(rpc,verdict);}});
  try{
   await env.connector.ports.activation.activate(activation,signal());
   await assert.rejects(env.connector.ports.invocation.start(invocation(name),signal()),message);
   await tick();assert.notEqual(verdict.value,'selected');
   if(name==='fs'||name==='subject'||name==='kind')assert.equal(verdict.value,'refused');
  }finally{await env.close();}
 }
});
test('unsupported invocations never open an ACP session',{timeout:15000},async()=>{
 const pngImage=png;const cases:((req:Invocation)=>void)[]=[
  req=>{req.binding={...req.binding,sessionRef:'sess'};},
  req=>{req.binding={...req.binding,workspaceRef:null};},
  req=>{req.binding={...req.binding,workspaceRef:'tmp/workspace'};},
  req=>{req.binding={...req.binding,workspaceRef:'/tmp/../workspace'};},
  req=>{req.binding={...req.binding,workspaceRef:'/tmp/./workspace'};},
  req=>{req.binding={...req.binding,modelId:'gpt-5.4'};},
  req=>{req.binding={...req.binding,accountRef:'acct'};},
  req=>{req.conversation={system:'stay'};},
  req=>{req.controls={temperature:0};},
  req=>{req.images=[pngImage];},
  req=>{req.embedding={};req.requiredCapabilities=[];},
  req=>{req.generation={mode:'raw'};},
  req=>{req.outputFormat={kind:'json'};},
  req=>{req.contextRefs=['note'];},
  req=>{req.requiredCapabilities=['input.image'];},
  req=>{req.use={...use,purpose:'model-inference'};},
  req=>{req.use={...use,authentication:'none'};},
  req=>{req.prompt='hello\0';},
  req=>{req.prompt='x'.repeat(32769);},
 ];
 for(const edit of cases){
  const env=open();
  try{
   await env.connector.ports.activation.activate(activation,signal());
   const req=invocation();edit(req);
   await assert.rejects(env.connector.ports.invocation.start(req,signal()),/unsupported ACP invocation/);
   assert.deepEqual(env.calls.map(call=>call.method),['initialize']);
  }finally{await env.close();}
 }
});
test('ACP handshake and terminal conditions fail closed',{timeout:15000},async()=>{
 const version=open({initialize:()=>({protocolVersion:1,info:{name:'fixture',version:'0'}})});
 try{await assert.rejects(version.connector.ports.activation.activate(activation,signal()),/invalid ACP initialize result/);assert.deepEqual(version.calls.map(call=>call.method),['initialize']);}finally{await version.close();}
 const auth=open({initialize:()=>({protocolVersion:2,info:{name:'fixture',version:'0'},authMethods:[{id:'token'}]})});
 try{await assert.rejects(auth.connector.ports.activation.activate(activation,signal()),/ACP authentication is not implemented/);assert.deepEqual(auth.calls.map(call=>call.method),['initialize']);}finally{await auth.close();}
 const commands=open({session:()=>({sessionId:'sess_1',availableCommands:['run']})});
 try{await commands.connector.ports.activation.activate(activation,signal());await assert.rejects(commands.connector.ports.invocation.start(invocation(),signal()),/invalid ACP session/);assert.deepEqual(commands.calls.map(call=>call.method),['initialize','session/new']);}finally{await commands.close();}
 const missing=open({onPrompt(rpc){rpc.notify('session/update',update('state_update',{state:'idle',background:[]}));}});
 try{await missing.connector.ports.activation.activate(activation,signal());await assert.rejects(missing.connector.ports.invocation.start(invocation(),signal()),/ACP stop reason missing/);}finally{await missing.close();}
 const background=open({onPrompt(rpc){rpc.notify('session/update',idle('end_turn',[{name:'job'}]));}});
 try{await background.connector.ports.activation.activate(activation,signal());await assert.rejects(background.connector.ports.invocation.start(invocation(),signal()),/ACP background work is not supported/);}finally{await background.close();}
 const refusal=open({onPrompt(rpc){rpc.notify('session/update',idle('refusal'));}});
 try{
  await refusal.connector.ports.activation.activate(activation,signal());
  await refusal.connector.ports.invocation.start(invocation(),signal());
  const seen:Event[]=[];for await(const event of refusal.connector.ports.events.events('r',2,signal()))seen.push(event);
  assert.equal(seen.at(-1)?.kind,'failed');assert.equal(seen.some(event=>event.kind==='completed'),false);
 }finally{await refusal.close();}
 const held=open({onPrompt:speak});
 try{
  const connection=await held.connector.ports.activation.activate(activation,signal());
  await held.connector.ports.invocation.start(invocation(),signal());
  await assert.rejects(held.connector.ports.activation.release(connection.connectionRef),/unconfirmed execution/);
 }finally{await held.close();}
});
test('ACP events wait for updates that arrive after the prompt acknowledgment',{timeout:15000},async()=>{
 const env=open();
 try{
  const m=manager(env.connector);await m.start(invocation(),activation,signal());
  const iter=m.stream('r',signal())[Symbol.asyncIterator]();
  const pending=iter.next();await tick();
  env.server.notify('session/update',update('agent_message',{messageId:'am',content:[{type:'text',text:'Bon'},{type:'text',text:'jour'}]}));
  env.server.notify('session/update',idle('max_tokens'));
  const seen:Event[]=[];const first=await pending;if(!first.done&&first.value)seen.push(first.value);
  while(seen.at(-1)?.kind!=='completed'){const step=await iter.next();if(step.done)break;seen.push(step.value);}
  assert.deepEqual(seen.map(event=>event.kind),['text_delta','completed']);
  assert.equal(seen[0]?.kind,'text_delta');if(seen[0]?.kind==='text_delta')assert.equal(seen[0].text,'Bonjour');
  assert.equal(seen[1]?.kind,'completed');if(seen[1]?.kind==='completed')assert.equal(seen[1].result?.finishReason,'max_tokens');
 }finally{await env.close();}
});
test('aborted and non-object ACP initialization send no session request',{timeout:15000},async()=>{
 const aborted=open();const stop=new AbortController();stop.abort();
 try{await assert.rejects(aborted.connector.ports.activation.activate(activation,stop.signal),/ACP activation rejected/);assert.deepEqual(aborted.calls,[]);}finally{await aborted.close();}
 const blank=open({initialize:()=>null});
 try{await assert.rejects(blank.connector.ports.activation.activate(activation,signal()),/invalid ACP initialize result/);assert.deepEqual(blank.calls.map(call=>call.method),['initialize']);}finally{await blank.close();}
 const c2s=new PassThrough(),s2c=new PassThrough();
 assert.throws(()=>createAcpConnector({activationId:'local',streams:{input:s2c,output:c2s},localOnlyConfirmed:false as true}),/invalid ACP config/);
 c2s.destroy();s2c.destroy();
});
