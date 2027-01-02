import {randomUUID} from 'node:crypto';
import type {Readable,Writable} from 'node:stream';
import type {Activation,Approval,ConnectorDescriptor,Event,Invocation} from './contracts.ts';
import type {Connector} from './sdk.ts';
import {createJsonRpc} from './jsonrpc.ts';
import {parseInvocation} from './validation.ts';
export interface CodexAppServerConfig {activationId:string;model:string;streams:{input:Readable;output:Writable};localOnlyConfirmed:true;timeoutMs?:number}
const capabilities=['input.text','output.text','execution.streaming'] as const;
const clientInfo={name:'inference-connect',title:'Inference Connect',version:'0.1.0-alpha.0'};
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const idOk=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const note=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=1024&&!x.includes('\0');
const keys=(o:Record<string,unknown>,allowed:readonly string[])=>Object.keys(o).every(k=>allowed.includes(k));
type Open={id:string;description:string;expiresAt:string;emitted:boolean;settled:boolean;resolve:(value:unknown)=>void;reject:(reason:Error)=>void};
type Notice={kind:'text'|'reasoning';text:string;itemId?:string}|{kind:'approval'}|{kind:'decided';decision:'approve'|'reject'}|{kind:'done';status:'completed'|'interrupted'|'failed'}|{kind:'fault';message:string};
/**
 * Fixture-backed Codex app-server subset. The host owns both streams.
 * No process is spawned and no command, file change, or tool is executed.
 */
export function createCodexAppServerConnector(config:CodexAppServerConfig):Connector & {dispose():Promise<void>} {
 const {activationId,model}=config;
 if(!/^[a-zA-Z0-9._-]{1,128}$/.test(activationId)||!idOk(model)||config.localOnlyConfirmed!==true||!config.streams||typeof config.streams.input?.read!=='function'||typeof config.streams.output?.write!=='function')throw Error('invalid Codex config');
 const timeoutMs=config.timeoutMs??30000;
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000)throw Error('invalid Codex config');
 const descriptor:ConnectorDescriptor=Object.freeze({schemaVersion:'connector/v1',id:'codex-app-server',version:'0.1.0',ports:Object.freeze(['discovery','activation','invocation','events','approval'] as const)});
 const queue:Notice[]=[];
 let rpc:ReturnType<typeof createJsonRpc>|null=null,lease:string|null=null,wait:(()=>void)|null=null,open:Open|null=null;
 let activating=false,starting=false,disposed=false,quarantined=false,dirty=false,turnOpen=false,reading=false,reasoning=false,finished=false,failure:string|null=null;
 let threadId:string|null=null,turnId:string|null=null,hintedThread:string|null=null,hintedTurn:string|null=null,outputBytes=0,seq=2;
 let turn:{id:string;turnId:string;complete:boolean}|null=null;
 function wake(){const fn=wait;wait=null;fn?.();}
 function rejectOpen(reason:Error){if(open&&!open.settled){open.settled=true;open.reject(reason);}}
 function fault(message:string){if(failure)return;failure=message;quarantined=true;queue.push({kind:'fault',message});wake();rejectOpen(Error(message));}
 function push(notice:Notice){if(failure)return;if(queue.length>=256){fault('Codex event limit');return;}queue.push(notice);wake();}
 function observe(kind:'thread'|'turn',id:unknown){
  if(!idOk(id)){fault(kind==='thread'?'invalid Codex thread':'invalid Codex turn');return false;}
  const current=kind==='thread'?threadId:turnId,hinted=kind==='thread'?hintedThread:hintedTurn;
  if((current&&id!==current)||(hinted&&id!==hinted)){fault(kind==='thread'?'Codex thread mismatch':'Codex turn mismatch');return false;}
  if(kind==='thread')hintedThread=id;else hintedTurn=id;return true;
 }
 function optionalThread(v:unknown){if(v===undefined)return true;return idOk(v)&&observe('thread',v)&&!failure;}
 function optionalTurn(v:unknown){if(v===undefined)return true;return idOk(v)&&observe('turn',v)&&!failure;}
 function textOf(params:unknown){
  if(!obj(params)||!keys(params,['delta','itemId','threadId','turnId'])||typeof params.delta!=='string'||params.delta.length<1||params.delta.length>32768||params.delta.includes('\0'))return null;
  if((params.itemId!==undefined&&!idOk(params.itemId))||!optionalThread(params.threadId)||!optionalTurn(params.turnId)||failure)return null;
  return {text:params.delta,itemId:typeof params.itemId==='string'?params.itemId:undefined};
 }
 function queueText(kind:'text'|'reasoning',params:unknown){
  if(!turnOpen||finished){fault('unexpected Codex output');return;}
  const parsed=textOf(params);if(!parsed){fault('invalid Codex output');return;}
  const bytes=Buffer.byteLength(parsed.text);if(outputBytes+bytes>262144){fault('Codex output too large');return;}
  outputBytes+=bytes;if(kind==='reasoning')reasoning=true;push({kind,text:parsed.text,itemId:parsed.itemId});
 }
 const V0160_THREAD_START_KEYS=['activePermissionProfile','approvalPolicy','approvalsReviewer','cwd','disabledPluginIds','instructionSources','model','modelProvider','multiAgentMode','reasoningEffort','runtimeWorkspaceRoots','sandbox','serviceTier','thread'] as const;
 const V0160_THREAD_KEYS=['agentNickname','agentRole','canAcceptDirectInput','cliVersion','createdAt','cwd','daybreakEnabled','environments','ephemeral','extra','forkedFromId','gitInfo','historyMode','id','model','modelProvider','name','originator','parentThreadId','path','preview','projectId','reasoningEffort','recencyAt','section','sectionEnteredAt','sessionId','source','status','threadSource','turns','updatedAt'] as const;
 function threadOf(value:unknown){
  if(!obj(value)||!keys(value,V0160_THREAD_KEYS)||!observe('thread',value.id))return false;
  if(value.sessionId!==undefined&&!idOk(value.sessionId))return false;
  if(value.preview!==undefined&&(typeof value.preview!=='string'||value.preview.length>1024))return false;
  if(value.ephemeral!==undefined&&typeof value.ephemeral!=='boolean')return false;
  if(value.modelProvider!==undefined&&(typeof value.modelProvider!=='string'||value.modelProvider.length<1||value.modelProvider.length>128))return false;
  if(value.createdAt!==undefined&&typeof value.createdAt!=='string'&&(typeof value.createdAt!=='number'||!Number.isFinite(value.createdAt)))return false;
  return true;
 }
 const V0160_TURN_KEYS=['completedAt','durationMs','error','id','items','itemsView','startedAt','status'] as const;
 const V0160_BENIGN_NOTIFICATIONS=new Set([
  'remoteControl/status/changed',
  'account/updated',
  'account/rateLimits/updated',
  'warning',
  'mcpServer/startupStatus/updated',
  'thread/status/changed',
  'thread/tokenUsage/updated',
  'item/started',
  'item/completed',
  'hook/started',
  'hook/completed',
  'error',
 ]);
 function turnShape(value:unknown,status:'inProgress'|'completed'|'interrupted'|'failed'){
  if(!obj(value)||!keys(value,V0160_TURN_KEYS)||value.status!==status||!observe('turn',value.id))return false;
  if(value.items!==undefined&&(!Array.isArray(value.items)||value.items.length>256))return false;
  if(status==='failed')return obj(value.error)&&keys(value.error,['message'])&&note(value.error.message);
  return value.error===undefined||value.error===null;
 }
 function onNotification(method:string,params:unknown){
  if(failure)return;
  if(method==='thread/started'){if(!obj(params)||!keys(params,['thread'])||!threadOf(params.thread))fault('invalid Codex thread');return;}
  if(method==='turn/started'){if(!obj(params)||!keys(params,['threadId','turn'])||!optionalThread(params.threadId)||!turnShape(params.turn,'inProgress'))fault('invalid Codex turn');return;}
  if(method==='serverRequest/resolved'){
   if(!obj(params)||!keys(params,['threadId','requestId'])||params.threadId!==threadId||!note(params.requestId))fault('invalid Codex notification');
   return;
  }
  if(V0160_BENIGN_NOTIFICATIONS.has(method)){
   if(!obj(params))fault('invalid Codex notification');
   return;
  }
  if(method==='item/agentMessage/delta'){queueText('text',params);return;}
  if(method==='item/reasoning/textDelta'){queueText('reasoning',params);return;}
  if(method==='turn/completed'){
   if(!obj(params)||!keys(params,['threadId','turn'])||!optionalThread(params.threadId)||!obj(params.turn)||!['completed','interrupted','failed'].includes(String(params.turn.status))||!turnShape(params.turn,params.turn.status as 'completed'|'interrupted'|'failed')){fault('invalid Codex turn');return;}
   if(finished||(open&&!open.settled)){fault('Codex turn ended during approval');return;}
   finished=true;push({kind:'done',status:params.turn.status as 'completed'|'interrupted'|'failed'});return;
  }
  fault('unsupported Codex notification');
 }
 const V0160_FILE_APPROVAL_KEYS=['grantRoot','itemId','reason','startedAtMs','threadId','turnId'] as const;
 const V0160_COMMAND_APPROVAL_KEYS=['approvalId','availableDecisions','command','commandActions','cwd','environmentId','itemId','kind','networkApprovalContext','proposedExecpolicyAmendment','proposedNetworkPolicyAmendments','reason','startedAtMs','threadId','turnId'] as const;
 function onRequest(method:string,params:unknown){
  const file=method==='item/fileChange/requestApproval';
  if(method!=='item/commandExecution/requestApproval'&&!file){fault('unsupported Codex request');throw Error('unsupported Codex request');}
  const allowed=file?V0160_FILE_APPROVAL_KEYS:V0160_COMMAND_APPROVAL_KEYS;
  if(failure||finished||!turnOpen||!threadId||open||!obj(params)||!keys(params,allowed)||!idOk(params.itemId)||params.threadId!==threadId||!observe('turn',params.turnId)){fault('invalid Codex approval');throw Error('invalid Codex approval');}
  if(params.availableDecisions!==undefined&&!Array.isArray(params.availableDecisions)){fault('invalid Codex approval');throw Error('invalid Codex approval');}
  for(const field of ['reason','command','cwd','grantRoot']){const v=params[field];if(v!==undefined&&v!==null&&!note(v)){fault('invalid Codex approval');throw Error('invalid Codex approval');}}
  const approvalId=typeof params.approvalId==='string'&&idOk(params.approvalId)?params.approvalId:params.itemId as string;
  const command=params.command,cwd=params.cwd,reason=params.reason,root=params.grantRoot;
  const description=file?(typeof root==='string'?root:typeof reason==='string'?reason:'file change'):(typeof command==='string'?command:typeof cwd==='string'?cwd:typeof reason==='string'?reason:'command execution');
  return new Promise((resolve,reject)=>{
   open={id:approvalId,description,expiresAt:new Date(Date.now()+300000).toISOString(),emitted:false,settled:false,resolve,reject};
   push({kind:'approval'});
  });
 }
 function take(signal:AbortSignal):Promise<Notice>{
  const queued=queue.shift();if(queued)return Promise.resolve(queued);
  if(signal.aborted)return Promise.reject(Error('Codex stream aborted'));
  return new Promise((resolve,reject)=>{
   let settled=false;
   const finish=(err:Error|null,value?:Notice)=>{if(settled)return;settled=true;if(wait===ready)wait=null;signal.removeEventListener('abort',abort);if(err)reject(err);else resolve(value as Notice);};
   const abort=()=>{if(wait!==ready)return;finish(Error('Codex stream aborted'));};
   const ready=()=>{const n=queue.shift();finish(n?null:Error('Codex stream aborted'),n);};
   signal.addEventListener('abort',abort,{once:true});wait=ready;
   const late=queue.shift();if(late)finish(null,late);
  });
 }
 async function inspect(signal:AbortSignal){if(disposed||signal.aborted)throw Error('discovery aborted');return {descriptor,capabilityIds:[...capabilities]};}
 return {descriptor,ports:{
  discovery:{inspect},
  activation:{async activate(a:Activation,signal:AbortSignal){
   if(disposed||quarantined||activating||rpc||lease||signal.aborted||a.schemaVersion!=='activation/v1'||a.id!==activationId||a.connectorId!==descriptor.id||a.kind!=='attach'||a.transport!=='stdio'||a.protocol!=='codex-app-server'||a.ownership!=='borrowed'||a.lifecycle!=='one-shot')throw Error('Codex activation rejected');
   activating=true;const peer=createJsonRpc(config.streams.input,config.streams.output,{onRequest,onNotification,timeoutMs,requireJsonRpcVersion:false});rpc=peer;
   try{
    const init=await peer.request('initialize',{clientInfo},signal);
    if(!obj(init)||signal.aborted||disposed)throw Error('invalid Codex initialize result');
    peer.notify('initialized',{});
    if(failure||signal.aborted||disposed)throw Error(failure??'activation aborted');
    lease=randomUUID();return {connectionRef:lease};
   }catch(e){quarantined=true;peer.close();if(rpc===peer)rpc=null;throw e;}finally{activating=false;}
  },async release(ref:string){
   if(ref!==lease||lease===null)throw Error('unknown connection');
   if(starting||dirty||(turn&&!turn.complete))throw Error('unconfirmed execution; dispose required');
   lease=null;
  }},
  invocation:{async start(input:Invocation,signal:AbortSignal){
   const request=parseInvocation(input);const b=request.binding;
   if(disposed||quarantined||!rpc||!lease||turn||starting||dirty||signal.aborted||b.connectorId!==descriptor.id||b.activationId!==activationId||b.engineId!=='codex'||b.modelId!==model||b.sessionRef!==null||b.accountRef!==null||b.workspaceRef!==null||request.contextRefs.length!==0||request.use.authentication!=='native'||request.use.purpose!=='agent-task'||request.conversation||request.controls||request.outputFormat||request.generation||request.images||request.embedding||request.prompt.includes('\0')||Buffer.byteLength(request.prompt)>32768||request.requiredCapabilities.some(c=>!capabilities.includes(c as typeof capabilities[number])))throw Error('unsupported Codex invocation');
   const peer=rpc;starting=true;turnOpen=true;
   try{
    const thread=await peer.request('thread/start',{model},signal);
    if(!obj(thread)||!keys(thread,V0160_THREAD_START_KEYS)||!threadOf(thread.thread)||!idOk((thread.thread as {id:unknown}).id))throw Error('invalid Codex thread');
    threadId=(thread.thread as {id:string}).id;
    const started=await peer.request('turn/start',{threadId,input:[{type:'text',text:request.prompt}]},signal);
    if(!obj(started)||!keys(started,['turn'])||!turnShape(started.turn,'inProgress')||!idOk((started.turn as {id:unknown}).id))throw Error('invalid Codex turn');
    turnId=(started.turn as {id:string}).id;
    if(failure||signal.aborted||disposed||!lease)throw Error(failure??'start aborted');
    turn={id:request.id,turnId,complete:false};return {executionId:request.id,nativeSessionRef:threadId,nativeTurnRef:turnId};
   }catch(e){quarantined=true;dirty=true;rejectOpen(e instanceof Error?e:Error('Codex start failed'));throw e;}finally{starting=false;}
  }},
  events:{async *events(id:string,after:number,signal:AbortSignal):AsyncGenerator<Event>{
   const current=turn;
   if(disposed||!current||current.id!==id||reading||current.complete||after!==seq||signal.aborted)throw Error('Codex stream not resumable');
   if(quarantined&&!queue.some(n=>n.kind==='fault'))throw Error('Codex stream not resumable');
   reading=true;let paused=false;
   const at=()=>new Date().toISOString();
   try{
    while(true){
     const n=await take(signal);
     if(n.kind==='fault'||failure)throw Error(n.kind==='fault'?n.message:failure??'Codex stream failed');
     if(n.kind==='text'||n.kind==='reasoning'){
      const kind=n.kind==='text'?'text_delta':'reasoning_delta';
      const event:Event=n.itemId
        ?{schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind,text:n.text,nativeRef:n.itemId,nativeSessionRef:threadId,nativeTurnRef:current.turnId,nativeItemRef:n.itemId}
        :{schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind,text:n.text,nativeSessionRef:threadId,nativeTurnRef:current.turnId,nativeItemRef:null};
      yield event;continue;
     }
     if(n.kind==='approval'){
      if(!open||open.settled)throw Error('invalid Codex approval');
      const approval:Approval={schemaVersion:'approval/v1',id:open.id,executionId:id,nativeRequestRef:open.id,description:open.description,expiresAt:open.expiresAt,options:['approve','reject']};
      open.emitted=true;paused=true;yield {schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'approval_required',approval};return;
     }
     if(n.kind==='decided'){if(!open)throw Error('invalid Codex approval');yield {schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'approval_decided',approvalId:open.id,decision:n.decision};continue;}
     if(n.kind!=='done')throw Error('Codex stream failed');
     current.complete=true;
     const done:Event=n.status==='completed'
       ?{schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'completed',nativeRef:current.turnId,nativeSessionRef:threadId,nativeTurnRef:current.turnId,result:{servedModel:model,finishReason:'completed',usage:{},reasoningTraceObserved:reasoning}}
       :n.status==='interrupted'
         ?{schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'cancelled',nativeRef:current.turnId,nativeSessionRef:threadId,nativeTurnRef:current.turnId}
         :{schemaVersion:'execution-event/v1',executionId:id,seq:++seq,at:at(),kind:'failed',nativeRef:current.turnId,nativeSessionRef:threadId,nativeTurnRef:current.turnId};
     yield done;return;
    }
   }finally{reading=false;if(!paused&&!current.complete){quarantined=true;dirty=true;rejectOpen(Error('Codex stream aborted'));}}
  }},
  approval:{async decide(id:string,approvalId:string,decision:'approve'|'reject',signal:AbortSignal){
   if(!turn||turn.id!==id||!open||open.id!==approvalId||!open.emitted||open.settled||signal.aborted||failure||Date.parse(open.expiresAt)<=Date.now())throw Error('invalid approval decision');
   open.settled=true;queue.push({kind:'decided',decision});wake();open.resolve({decision:decision==='approve'?'accept':'decline'});
  }}
 },async dispose(){disposed=true;quarantined=true;rejectOpen(Error('Codex stream closed'));rpc?.close();rpc=null;lease=null;}};
}
