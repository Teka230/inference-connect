import {randomUUID} from 'node:crypto';
import type {Readable,Writable} from 'node:stream';
import type {Activation,Approval,ConnectorDescriptor,Event,Invocation} from './contracts.ts';
import type {Connector} from './sdk.ts';
import {createJsonRpc} from './jsonrpc.ts';
import {parseInvocation} from './validation.ts';
export interface AcpConfig {activationId:string;streams:{input:Readable;output:Writable};localOnlyConfirmed:true;timeoutMs?:number}
const capabilities=['input.text','output.text','execution.streaming'] as const;
const info={name:'inference-connect',title:'Inference Connect',version:'0.1.0-alpha.0'};
const stops=['end_turn','max_tokens','max_turn_requests','refusal','cancelled','error'] as const;
type Stop=(typeof stops)[number];
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const idOk=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const plain=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=1024&&!x.includes('\0');
const meta=(o:Record<string,unknown>)=>!Object.hasOwn(o,'_meta')||o._meta===null||obj(o._meta);
const allowed=(o:Record<string,unknown>,keys:readonly string[],required:readonly string[])=>Object.keys(o).every(k=>keys.includes(k))&&required.every(k=>Object.hasOwn(o,k))&&meta(o);
const absolute=(v:string)=>v.length<=1024&&v.startsWith('/')&&!v.includes('\0')&&!v.includes('\\')&&v.split('/').every(p=>p!=='.'&&p!=='..');
function validInitialize(init:unknown){
 if(!obj(init)||!allowed(init,['protocolVersion','capabilities','info','authMethods','_meta'],['protocolVersion','info'])||init.protocolVersion!==2||!Number.isInteger(init.protocolVersion)||!obj(init.info))return false;
 const about=init.info;
 if(!allowed(about,['name','title','version','_meta'],['name','version'])||!plain(about.name)||!plain(about.version)||(Object.hasOwn(about,'title')&&about.title!==null&&!plain(about.title)))return false;
 return (init.capabilities===undefined||obj(init.capabilities))&&(init.authMethods===undefined||Array.isArray(init.authMethods)&&init.authMethods.length===0);
}
type Open={id:string;title:string;expiresAt:string;allowOption?:string;rejectOption?:string;emitted:boolean;settled:boolean;resolve:(value:unknown)=>void;reject:(reason:Error)=>void};
type Notice={kind:'text'|'reasoning';text:string;messageId:string}|{kind:'approval'}|{kind:'decided';decision:'approve'|'reject'}|{kind:'done';stop:Stop}|{kind:'fault';message:string};
/**
 * Fixture-backed ACP v2 subset. The host owns both streams.
 * No process is spawned, no session is resumed, and no tool is executed.
 */
export function createAcpConnector(config:AcpConfig):Connector & {dispose():Promise<void>} {
 const {activationId}=config;
 if(!/^[a-zA-Z0-9._-]{1,128}$/.test(activationId)||config.localOnlyConfirmed!==true||!config.streams||typeof config.streams.input?.read!=='function'||typeof config.streams.output?.write!=='function')throw Error('invalid ACP config');
 const timeoutMs=config.timeoutMs??30000;
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000)throw Error('invalid ACP config');
 const descriptor:ConnectorDescriptor=Object.freeze({schemaVersion:'connector/v1',id:'acp',version:'0.1.0',ports:Object.freeze(['discovery','activation','invocation','events','approval'] as const)});
 const queue:Notice[]=[];const agentSeen=new Set<string>(),thoughtSeen=new Set<string>();
 let rpc:ReturnType<typeof createJsonRpc>|null=null,lease:string|null=null,wait:(()=>void)|null=null,open:Open|null=null;
 let activating=false,starting=false,disposed=false,quarantined=false,dirty=false,sessionOpen=false,reading=false,reasoning=false,finished=false,failure:string|null=null;
 let sessionId:string|null=null,hintedSession:string|null=null,promptMessageId:string|null=null,hintedUser:string|null=null,outputBytes=0,seq=2;
 let turn:{id:string;messageId:string;complete:boolean}|null=null;
 function wake(){const fn=wait;wait=null;fn?.();}
 function rejectOpen(reason:Error){if(open&&!open.settled){open.settled=true;open.reject(reason);}}
 function fault(message:string){if(failure)return;failure=message;quarantined=true;queue.push({kind:'fault',message});wake();rejectOpen(Error(message));}
 function push(notice:Notice){if(failure)return;if(queue.length>=256){fault('ACP event limit');return;}queue.push(notice);wake();}
 function seeSession(id:unknown){if(!idOk(id)){fault('invalid ACP session');return false;}if((sessionId&&id!==sessionId)||(hintedSession&&hintedSession!==id)){fault('ACP session mismatch');return false;}hintedSession=id;return true;}
 function textBlock(v:unknown){if(!obj(v)||!allowed(v,['type','text','_meta'],['type','text'])||v.type!=='text'||typeof v.text!=='string'||v.text.length>32768||v.text.includes('\0'))return null;return v.text;}
 function emitText(kind:'text'|'reasoning',messageId:string,text:string){
  if(!text)return;
  const bytes=Buffer.byteLength(text);if(outputBytes+bytes>262144){fault('ACP output too large');return;}
  outputBytes+=bytes;if(kind==='reasoning')reasoning=true;push({kind,text,messageId});
 }
 function chunk(kind:'text'|'reasoning',update:Record<string,unknown>,seen:Set<string>){
  if(!allowed(update,['sessionUpdate','messageId','content','_meta'],['sessionUpdate','messageId','content'])||!idOk(update.messageId)){fault('invalid ACP update');return;}
  const text=textBlock(update.content);if(text===null){fault('invalid ACP update');return;}
  if(text){seen.add(update.messageId);emitText(kind,update.messageId,text);}
 }
 function snapshot(kind:'text'|'reasoning',update:Record<string,unknown>,seen:Set<string>){
  if(!allowed(update,['sessionUpdate','messageId','content','_meta'],['sessionUpdate','messageId'])||!idOk(update.messageId)||!Object.hasOwn(update,'content')||!Array.isArray(update.content)){fault('invalid ACP update');return;}
  if(seen.has(update.messageId)||seen.has('snapshot:'+update.messageId)){fault('ACP message replacement');return;}
  let text='';for(const block of update.content){const part=textBlock(block);if(part===null){fault('invalid ACP update');return;}text+=part;}
  seen.add('snapshot:'+update.messageId);emitText(kind,update.messageId,text);
 }
 function userUpdate(update:Record<string,unknown>,chunked:boolean){
  if(!idOk(update.messageId)){fault('invalid ACP update');return;}
  if((promptMessageId&&update.messageId!==promptMessageId)||(hintedUser&&hintedUser!==update.messageId)){fault('ACP user message mismatch');return;}
  hintedUser=update.messageId;
  if(chunked){if(!allowed(update,['sessionUpdate','messageId','content','_meta'],['sessionUpdate','messageId','content'])||textBlock(update.content)===null)fault('invalid ACP update');return;}
  if(!allowed(update,['sessionUpdate','messageId','content','_meta'],['sessionUpdate','messageId'])){fault('invalid ACP update');return;}
  if(!Object.hasOwn(update,'content')||update.content===null)return;
  if(!Array.isArray(update.content)||update.content.some(block=>textBlock(block)===null))fault('invalid ACP update');
 }
 function stopOf(update:Record<string,unknown>):Stop|null{
  if(!Object.hasOwn(update,'stopReason')||update.stopReason===null)return null;
  if(typeof update.stopReason!=='string'||!stops.includes(update.stopReason as Stop))return null;
  return update.stopReason as Stop;
 }
 function onState(update:Record<string,unknown>){
  if(!allowed(update,['sessionUpdate','state','background','_meta','stopReason','error'],['sessionUpdate','state'])){fault('invalid ACP update');return;}
  const background=update.background;if(background!==undefined&&background!==null&&(!Array.isArray(background)||background.length!==0)){fault('ACP background work is not supported');return;}
  if(update.state==='running'||update.state==='requires_action'){if(Object.hasOwn(update,'stopReason')||Object.hasOwn(update,'error'))fault('invalid ACP update');return;}
  if(update.state!=='idle'){fault('unsupported ACP update');return;}
  if(!Array.isArray(background)){fault('ACP background unreported');return;}
  const stop=stopOf(update);if(!stop){fault('ACP stop reason missing');return;}
  if(stop==='error'){const error=update.error;if(error!==undefined&&(!obj(error)||!allowed(error,['code','message'],['code','message'])||typeof error.code!=='number'||!Number.isSafeInteger(error.code)||!plain(error.message))){fault('invalid ACP update');return;}}
  else if(Object.hasOwn(update,'error')){fault('invalid ACP update');return;}
  if(finished||(open&&!open.settled)){fault('ACP turn ended during approval');return;}
  finished=true;push({kind:'done',stop});
 }
 function onUpdate(params:unknown){
  if(finished){fault('unexpected ACP output');return;}
  if(!sessionOpen||!obj(params)||!allowed(params,['sessionId','update','_meta'],['sessionId','update'])||!seeSession(params.sessionId)||!obj(params.update)||typeof params.update.sessionUpdate!=='string'){fault('invalid ACP update');return;}
  const update=params.update;
  if(update.sessionUpdate==='user_message_chunk'){userUpdate(update,true);return;}
  if(update.sessionUpdate==='user_message'){userUpdate(update,false);return;}
  if(update.sessionUpdate==='agent_message_chunk'){chunk('text',update,agentSeen);return;}
  if(update.sessionUpdate==='agent_message'){snapshot('text',update,agentSeen);return;}
  if(update.sessionUpdate==='agent_thought_chunk'){chunk('reasoning',update,thoughtSeen);return;}
  if(update.sessionUpdate==='agent_thought'){snapshot('reasoning',update,thoughtSeen);return;}
  if(update.sessionUpdate==='state_update'){onState(update);return;}
  fault('unsupported ACP update');
 }
 function onRequest(method:string,params:unknown,rpcId?:string|number){
  if(method!=='session/request_permission'){fault('unsupported ACP request');throw Error('unsupported ACP request');}
  const id=typeof rpcId==='number'?String(rpcId):rpcId;
  if(failure||finished||!sessionId||open||!idOk(id)||!obj(params)||!allowed(params,['sessionId','title','description','options','subject','_meta'],['sessionId','title','options'])||params.sessionId!==sessionId||!plain(params.title)||(Object.hasOwn(params,'description')&&params.description!==null&&!plain(params.description))||(Object.hasOwn(params,'subject')&&params.subject!==null)||!Array.isArray(params.options)){fault('invalid ACP approval');throw Error('invalid ACP approval');}
  const choice=parseOptions(params.options);if(!choice){fault('invalid ACP approval');throw Error('invalid ACP approval');}
  return new Promise((resolve,reject)=>{open={id,title:params.title as string,expiresAt:new Date(Date.now()+300000).toISOString(),allowOption:choice.allow,rejectOption:choice.reject,emitted:false,settled:false,resolve,reject};push({kind:'approval'});});
 }
 function parseOptions(values:unknown[]){if(values.length<1||values.length>8)return null;let allow:string|undefined,reject:string|undefined;const ids=new Set<string>();for(const value of values){if(!obj(value)||!allowed(value,['optionId','name','kind','_meta'],['optionId','name','kind'])||!idOk(value.optionId)||typeof value.name!=='string'||value.name.length<1||value.name.length>256||value.name.includes('\0')||ids.has(value.optionId))return null;ids.add(value.optionId);if(value.kind==='allow_once'){if(allow)return null;allow=value.optionId;}else if(value.kind==='reject_once'){if(reject)return null;reject=value.optionId;}else if(value.kind!=='allow_always'&&value.kind!=='reject_always')return null;}return {allow,reject};}
 function take(signal:AbortSignal):Promise<Notice>{
  const queued=queue.shift();if(queued)return Promise.resolve(queued);
  if(signal.aborted)return Promise.reject(Error('ACP stream aborted'));
  return new Promise((resolve,reject)=>{
   let settled=false;
   const finish=(err:Error|null,value?:Notice)=>{if(settled)return;settled=true;if(wait===ready)wait=null;signal.removeEventListener('abort',abort);if(err)reject(err);else resolve(value as Notice);};
   const abort=()=>{if(wait!==ready)return;finish(Error('ACP stream aborted'));};
   const ready=()=>{const n=queue.shift();finish(n?null:Error('ACP stream aborted'),n);};
   signal.addEventListener('abort',abort,{once:true});wait=ready;const late=queue.shift();if(late)finish(null,late);
  });
 }
 function sessionResult(value:unknown){
  if(!obj(value)||!allowed(value,['sessionId','availableCommands','configOptions','_meta'],['sessionId'])||!seeSession(value.sessionId))return false;
  for(const field of ['availableCommands','configOptions']){const listed=value[field];if(listed!==undefined&&(!Array.isArray(listed)||listed.length!==0))return false;}
  return true;
 }
 async function inspect(signal:AbortSignal){if(disposed||signal.aborted)throw Error('discovery aborted');return {descriptor,capabilityIds:[...capabilities]};}
 return {descriptor,ports:{
  discovery:{inspect},
  activation:{async activate(a:Activation,signal:AbortSignal){
   if(disposed||quarantined||activating||rpc||lease||signal.aborted||a.schemaVersion!=='activation/v1'||a.id!==activationId||a.connectorId!==descriptor.id||a.kind!=='attach'||a.transport!=='stdio'||a.protocol!=='acp'||a.ownership!=='borrowed'||a.lifecycle!=='one-shot')throw Error('ACP activation rejected');
   activating=true;const peer=createJsonRpc(config.streams.input,config.streams.output,{onRequest,onNotification:(method,params)=>{if(method==='session/update')onUpdate(params);else fault('unsupported ACP notification');},timeoutMs});rpc=peer;
   try{
    const init=await peer.request('initialize',{protocolVersion:2,capabilities:{},info},signal);
    if(!validInitialize(init))throw Error(obj(init)&&Array.isArray(init.authMethods)&&init.authMethods.length?'ACP authentication is not implemented':'invalid ACP initialize result');
    if(failure||signal.aborted||disposed)throw Error(failure??'activation aborted');
    lease=randomUUID();return {connectionRef:lease};
   }catch(e){quarantined=true;peer.close();if(rpc===peer)rpc=null;throw e;}finally{activating=false;}
  },async release(ref:string){if(ref!==lease||lease===null)throw Error('unknown connection');if(starting||dirty||(turn&&!turn.complete))throw Error('unconfirmed execution; dispose required');lease=null;}},
  invocation:{async start(input:Invocation,signal:AbortSignal){
   const request=parseInvocation(input);const b=request.binding;
   if(disposed||quarantined||!rpc||!lease||turn||starting||dirty||signal.aborted||b.connectorId!==descriptor.id||b.activationId!==activationId||b.engineId!=='acp'||b.modelId!==null||b.sessionRef!==null||b.accountRef!==null||typeof b.workspaceRef!=='string'||!absolute(b.workspaceRef)||request.contextRefs.length!==0||request.use.authentication!=='native'||request.use.purpose!=='agent-task'||request.conversation||request.controls||request.outputFormat||request.generation||request.images||request.embedding||request.prompt.includes('\0')||Buffer.byteLength(request.prompt)>32768||request.requiredCapabilities.some(c=>!capabilities.includes(c as typeof capabilities[number])))throw Error('unsupported ACP invocation');
   const peer=rpc,cwd=b.workspaceRef;starting=true;sessionOpen=true;
   try{
    const created=await peer.request('session/new',{cwd},signal);
    if(!sessionResult(created)||!idOk((created as {sessionId:unknown}).sessionId))throw Error('invalid ACP session');
    sessionId=(created as {sessionId:string}).sessionId;
    const inserted=await peer.request('session/prompt',{sessionId,prompt:[{type:'text',text:request.prompt}]},signal);
    if(!obj(inserted)||!allowed(inserted,['messageId','_meta'],['messageId'])||!idOk(inserted.messageId)||(hintedUser!==null&&hintedUser!==inserted.messageId))throw Error('invalid ACP prompt');
    promptMessageId=inserted.messageId;if(failure||signal.aborted||disposed||!lease)throw Error(failure??'start aborted');
    turn={id:request.id,messageId:promptMessageId,complete:false};return {executionId:request.id,nativeSessionRef:sessionId,nativeTurnRef:promptMessageId};
   }catch(e){quarantined=true;dirty=true;rejectOpen(e instanceof Error?e:Error('ACP start failed'));throw e;}finally{starting=false;}
  }},
  events:{async *events(id:string,after:number,signal:AbortSignal):AsyncGenerator<Event>{
   const current=turn;
   if(disposed||!current||current.id!==id||reading||current.complete||after!==seq||signal.aborted)throw Error('ACP stream not resumable');
   if(quarantined&&!queue.some(n=>n.kind==='fault'))throw Error('ACP stream not resumable');
   reading=true;let paused=false;const at=()=>new Date().toISOString();
   try{
    while(true){
     const n=await take(signal);
     if(n.kind==='fault'||failure)throw Error(n.kind==='fault'?n.message:failure??'ACP stream failed');
     if(n.kind==='text'||n.kind==='reasoning'){const kind=n.kind==='text'?'text_delta':'reasoning_delta';const event:Event={schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind,text:n.text,nativeRef:n.messageId,nativeSessionRef:sessionId,nativeTurnRef:current.messageId,nativeItemRef:n.messageId};yield event;continue;}
     if(n.kind==='approval'){
      if(!open||open.settled)throw Error('invalid ACP approval');
      const approval:Approval={schemaVersion:'approval/v1',id:open.id,executionId:id,nativeRequestRef:open.id,description:open.title,expiresAt:open.expiresAt,options:['approve','reject']};
      open.emitted=true;paused=true;yield {schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'approval_required',approval};return;
     }
     if(n.kind==='decided'){if(!open)throw Error('invalid ACP approval');yield {schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'approval_decided',approvalId:open.id,decision:n.decision};continue;}
     if(n.kind!=='done')throw Error('ACP stream failed');
     current.complete=true;
     const done:Event=n.stop==='cancelled'?{schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'cancelled',nativeRef:current.messageId,nativeSessionRef:sessionId,nativeTurnRef:current.messageId}:n.stop==='error'||n.stop==='refusal'?{schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'failed',nativeRef:current.messageId,nativeSessionRef:sessionId,nativeTurnRef:current.messageId}:{schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'completed',nativeRef:current.messageId,nativeSessionRef:sessionId,nativeTurnRef:current.messageId,result:{servedModel:'acp-session',finishReason:n.stop,usage:{},reasoningTraceObserved:reasoning}};
     yield done;return;
    }
   }finally{reading=false;if(!paused&&!current.complete){quarantined=true;dirty=true;rejectOpen(Error('ACP stream aborted'));}}
  }},
  approval:{async decide(id:string,approvalId:string,decision:'approve'|'reject',signal:AbortSignal){
   if(!turn||turn.id!==id||!open||open.id!==approvalId||!open.emitted||open.settled||signal.aborted||failure||Date.parse(open.expiresAt)<=Date.now())throw Error('invalid approval decision');
   const optionId=decision==='approve'?open.allowOption:open.rejectOption;if(!optionId)throw Error(decision==='approve'?'ACP allow once option missing':'ACP reject once option missing');
   open.settled=true;queue.push({kind:'decided',decision});wake();open.resolve({outcome:{outcome:'selected',optionId}});
  }}
 },async dispose(){disposed=true;quarantined=true;rejectOpen(Error('ACP stream closed'));rpc?.close();rpc=null;lease=null;}};
}
