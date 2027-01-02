import type { Activation, Artifact, Invocation, UsagePolicy, Event, Receipt, GenerationResult } from './contracts.ts';
import type {EmbeddingSummary} from './embedding.ts';
import type { Connector } from './sdk.ts';
import {verifyArtifactBytes} from './artifacts.ts';
import {initial,reduce} from './lifecycle.ts';
import {policyGate} from './policy.ts';
import {parseArtifact,parseInvocation,parseUsagePolicy,parseEvent} from './validation.ts';
type Registry={get(id:string):Connector|undefined};
type Run={request:Invocation;policy:UsagePolicy;connector:Connector;state:ReturnType<typeof initial>;connection:string|null;session:string|null;turn:string|null;artifacts:Map<string,Artifact>;generationResult?:GenerationResult;embeddingResult?:EmbeddingSummary;busy:boolean};
const sameArtifact=(a:Artifact,b:Artifact)=>a.schemaVersion===b.schemaVersion&&a.id===b.id&&a.executionId===b.executionId&&a.nativeTurnRef===b.nativeTurnRef&&a.mediaType===b.mediaType&&a.bytes===b.bytes&&a.sha256===b.sha256&&a.origin===b.origin&&a.attribution===b.attribution&&a.contentRef===b.contentRef;
const terminal=(s:string)=>['completed','failed','cancelled'].includes(s);
/** In-memory coordinator for trusted connectors and host-supplied policy resolution.
 * Adapter events own sequence numbers after the manager's authorizing/started events.
 * A lost start acknowledgment is ambiguous; never retry the invocation.
 */
export function createExecutionManager(registry:Registry,resolvePolicy:(request:Invocation)=>Promise<UsagePolicy|null>) {
 const runs=new Map<string,Run>();
 function get(id:string){const r=runs.get(id);if(!r)throw Error('unknown execution');return r;}
 function apply(r:Run,e:Event){
  if(r.request.embedding&&(e.kind==='text_delta'||e.kind==='reasoning_delta'))throw Error('unexpected embedding text event');
  if(e.kind==='completed'){
   const wanted=r.request.embedding;
   if(Boolean(wanted)!==Boolean(e.embedding))throw Error('embedding result mismatch');
   if(wanted&&e.embedding&&(e.embedding.servedModel!==r.request.binding.modelId||e.embedding.vectors.length!==1+(wanted.additionalInputs?.length??0)||wanted.dimensions!==undefined&&e.embedding.dimensions!==wanted.dimensions))throw Error('embedding result mismatch');
  }
  if(e.kind==='artifact'&&r.artifacts.has(e.artifact.id))throw Error('duplicate artifact');
  if(e.kind==='artifact'&&r.artifacts.size>=32)throw Error('artifact limit');
  r.state=reduce(r.state,e);
  if(e.nativeSessionRef!==undefined&&e.nativeSessionRef!==null)r.session=e.nativeSessionRef;
  if(e.nativeTurnRef!==undefined&&e.nativeTurnRef!==null)r.turn=e.nativeTurnRef;
  if(e.kind==='completed'&&e.embedding)r.embeddingResult={servedModel:e.embedding.servedModel,dimensions:e.embedding.dimensions,inputCount:e.embedding.vectors.length,usage:structuredClone(e.embedding.usage),truncateRequested:r.request.embedding?.truncate??false};if(e.kind==='artifact')r.artifacts.set(e.artifact.id,structuredClone(e.artifact));if(e.kind==='completed'&&e.result)r.generationResult=structuredClone(e.result);}
 function local(r:Run,kind:'authorizing'|'started'|'failed'|'disconnected'){
  const event:Event={schemaVersion:'execution-event/v1',executionId:r.request.id,seq:r.state.seq+1,at:new Date().toISOString(),kind};
  apply(r,event);return event;
 }
 function receipt(r:Run):Receipt{return {schemaVersion:'execution-receipt/v1',executionId:r.request.id,bindingId:r.request.binding.id,policyId:r.policy.id,requestedModel:r.request.binding.modelId,servedModel:r.generationResult?.servedModel??r.embeddingResult?.servedModel??null,nativeSessionRef:r.session,nativeTurnRef:r.turn,state:r.state.state,lastSequence:r.state.seq,artifactRefs:[...r.artifacts.keys()],...(r.request.controls?{requestedControls:structuredClone(r.request.controls)}:{}),...(r.generationResult?{generationResult:structuredClone(r.generationResult)}:{}),...(r.embeddingResult?{embeddingResult:structuredClone(r.embeddingResult)}:{}),...(r.state.approval?{approval:structuredClone(r.state.approval)}:{})};}
 async function exclusive<T>(r:Run,fn:()=>Promise<T>):Promise<T>{if(r.busy)throw Error('execution busy');r.busy=true;try{return await fn();}finally{r.busy=false;}}
 /** Validated pull-based events, with no automatic content retention. One consumer per run. */
 async function* stream(id:string,signal:AbortSignal):AsyncGenerator<Event>{
  const r=get(id);
  if(r.busy)throw Error('execution busy');
  if(!['running','awaiting_approval','cancelling'].includes(r.state.state))throw Error('not streamable');
  r.busy=true;
  try{
   try{
    for await(const raw of r.connector.ports.events.events(id,r.state.seq,signal)){
     const e=parseEvent(raw);apply(r,e);yield e;
     if(terminal(r.state.state)||r.state.state==='disconnected'||r.state.state==='awaiting_approval')break;
    }
   }catch{if(!terminal(r.state.state)&&r.state.state!=='disconnected')yield local(r,'disconnected');}
   if(['running','cancelling'].includes(r.state.state))yield local(r,'disconnected');
  }finally{
   // An early iterator return abandons consumption, not the remote execution.
   try{if(['running','cancelling'].includes(r.state.state))local(r,'disconnected');}finally{r.busy=false;}
  }
 }
 return {
  async start(input:unknown,activation:Activation,signal:AbortSignal):Promise<Receipt>{
   const request=parseInvocation(input);const a=structuredClone(activation);
   if(signal.aborted)throw Error('aborted');
   if(runs.has(request.id))throw Error('duplicate execution');
   const connector=registry.get(request.binding.connectorId);
   if(!connector||a.schemaVersion!=='activation/v1'||a.id!==request.binding.activationId||a.connectorId!==connector.descriptor.id)throw Error('activation mismatch');
   const raw=await resolvePolicy(structuredClone(request));
   if(!raw)throw Error('missing policy');
   const policy=parseUsagePolicy(raw);
   if(!policyGate(request.binding,request.use,policy).allowed)throw Error('policy denied');
   if(signal.aborted||runs.has(request.id))throw Error('aborted or duplicate execution');
   const r:Run={request,policy,connector,state:initial(request.id),connection:null,session:request.binding.sessionRef??null,turn:null,artifacts:new Map(),busy:true};
   runs.set(request.id,r);local(r,'authorizing');
   let attempted=false;
   try{
    const connection=await connector.ports.activation.activate(a,signal);
    if(typeof connection.connectionRef!=='string'||!connection.connectionRef)throw Error('invalid connection acknowledgment');
    r.connection=connection.connectionRef;
    if(signal.aborted||!policyGate(request.binding,request.use,policy).allowed)throw Error('authorization expired or aborted');
    attempted=true;
    const ack=await connector.ports.invocation.start(structuredClone(request),signal);
    if(ack.executionId!==request.id||!(ack.nativeTurnRef===null||typeof ack.nativeTurnRef==='string'&&ack.nativeTurnRef.length>0)||!(ack.nativeSessionRef===undefined||ack.nativeSessionRef===null||typeof ack.nativeSessionRef==='string'&&ack.nativeSessionRef.length>0))throw Error('invalid start acknowledgment');
    if(ack.nativeSessionRef!==undefined)r.session=ack.nativeSessionRef;
    r.turn=ack.nativeTurnRef;local(r,'started');
   }catch{local(r,attempted?'disconnected':'failed');}
   finally{r.busy=false;}
   return receipt(r);
  },
  status(id:string){return receipt(get(id));},
  stream,
  async pump(id:string,signal:AbortSignal):Promise<Receipt>{
   for await(const _event of stream(id,signal)) { /* compatibility: caller explicitly discards events */ }
   return receipt(get(id));
  },
  async decide(id:string,approvalId:string,decision:'approve'|'reject',signal:AbortSignal){
   const r=get(id);return exclusive(r,async()=>{
    const a=r.state.approval;
    if(r.state.state!=='awaiting_approval'||!a||a.id!==approvalId||Date.parse(a.expiresAt)<=Date.now()||!a.options.includes(decision)||!r.connector.ports.approval||signal.aborted)throw Error('invalid approval decision');
    // Command acknowledgment is not an authoritative lifecycle event.
    try{await r.connector.ports.approval.decide(id,approvalId,decision,signal);}catch{local(r,'disconnected');}
    return receipt(r);
   });
  },
  async interrupt(id:string,signal:AbortSignal){
   const r=get(id);return exclusive(r,async()=>{
    if(!['running','awaiting_approval'].includes(r.state.state)||!r.connector.ports.control||signal.aborted)throw Error('not interruptible');
    try{await r.connector.ports.control.interrupt(id,signal);}catch{local(r,'disconnected');}
    return receipt(r);
   });
  },
  async reconcile(id:string,signal:AbortSignal){
   const r=get(id);return exclusive(r,async()=>{
    if(r.state.state!=='disconnected'||!r.connector.ports.control||signal.aborted)throw Error('not reconcilable');
    const after=r.state.seq;const e=parseEvent(await r.connector.ports.control.reconcile(id,after,signal));
    if(e.kind!=='reconciled'||e.seq!==after+1)throw Error('expected reconciliation');
    apply(r,e);return receipt(r);
   });
  },
  async listArtifacts(id:string,signal:AbortSignal){
   const r=get(id);return exclusive(r,async()=>{
    if(!r.connector.ports.artifact||signal.aborted)throw Error('artifact port unavailable');
    const listed=await r.connector.ports.artifact.list(id,signal);
    if(!Array.isArray(listed))throw Error('artifact list mismatch');
    const parsed=listed.map(item=>parseArtifact(item));
    const ids=[...r.artifacts.keys()];
    if(parsed.length!==ids.length||parsed.some((item,index)=>!sameArtifact(item,r.artifacts.get(ids[index]!)!)))throw Error('artifact list mismatch');
    return parsed.map(item=>structuredClone(item));
   });
  },
  async fetchArtifact(id:string,ref:string,signal:AbortSignal){
   const r=get(id);return exclusive(r,async()=>{
    const meta=r.artifacts.get(ref);
    if(!meta)throw Error('unknown artifact');
    if(!r.connector.ports.artifact||signal.aborted)throw Error('artifact port unavailable');
    const raw=await r.connector.ports.artifact.fetch(ref,signal);
    if(!(raw instanceof Uint8Array))throw Error('artifact bytes mismatch');
    const artifact=verifyArtifactBytes(meta,raw);
    return {artifact,bytes:new Uint8Array(raw)};
   });
  },
  async release(id:string){
   const r=get(id);return exclusive(r,async()=>{
    if(!terminal(r.state.state))throw Error('execution not terminal');
    if(r.connection!==null){await r.connector.ports.activation.release(r.connection);r.connection=null;}
   });
  }
 };
}
