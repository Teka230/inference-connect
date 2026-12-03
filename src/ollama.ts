import {randomUUID} from 'node:crypto';
import type {Activation,ConnectorDescriptor,Event,Invocation} from './contracts.ts';
import type {Connector} from './sdk.ts';
import {createLocalHttpTransport} from './http-transport.ts';
export interface OllamaConfig {activationId:string;model:string;port?:number;timeoutMs?:number;localOnlyConfirmed:true}
const capabilities=['input.text','output.text','execution.streaming'] as const;
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const remote=(x:Record<string,unknown>)=>Boolean(x.remote_host||x.remote_model);
type Chunk={text:string;done:boolean};
function decode(raw:unknown,model:string):Chunk{
 if(!obj(raw)||raw.error!==undefined||raw.model!==model||typeof raw.done!=='boolean'||!obj(raw.message)||raw.message.role!=='assistant'||typeof raw.message.content!=='string'||raw.message.content.length>262144)throw Error('invalid Ollama chat frame');
 for(const field of ['tool_calls','images']){const v=raw.message[field];if(v!==undefined&&v!==null&&(!Array.isArray(v)||v.length!==0))throw Error('unsupported Ollama output');}
 return {text:raw.message.content,done:raw.done};
}
/** Local-only text adapter for an already-running, host-verified daemon. No native session or control port. */
export function createOllamaConnector(config:OllamaConfig):Connector & {dispose():Promise<void>} {
 const {activationId,model}=config;
 if(!/^[a-zA-Z0-9._-]{1,128}$/.test(activationId)||typeof model!=='string'||!/^[a-zA-Z0-9._/-]+:[a-zA-Z0-9._-]+$/.test(model)||model.length>256||/(?:^|[:_-])cloud(?:$|[:_-])/i.test(model)||config.localOnlyConfirmed!==true)throw Error('invalid Ollama config');
 const http=createLocalHttpTransport({port:config.port??11434,timeoutMs:config.timeoutMs??120000,routes:[{id:'tags',method:'GET',path:'/api/tags',response:'json'},{id:'show',method:'POST',path:'/api/show',response:'json'},{id:'chat',method:'POST',path:'/api/chat',response:'ndjson'}]});
 const descriptor:ConnectorDescriptor=Object.freeze({schemaVersion:'connector/v1',id:'ollama',version:'0.1.0',ports:Object.freeze(['discovery','activation','invocation','events'] as const)});
 type Run={id:string;abort:AbortController;source:AsyncGenerator<unknown>;first:Chunk|null;reading:boolean;complete:boolean};
 let lease:string|null=null,activating=false,disposed=false,quarantined=false,run:Run|null=null;
 async function inspect(signal:AbortSignal){
  const tags=await http.json('tags',undefined,signal);
  if(!obj(tags)||!Array.isArray(tags.models)||tags.models.length>2048)throw Error('invalid Ollama inventory');
  const matches=tags.models.filter(m=>obj(m)&&m.name===model&&m.model===model);
  if(matches.length!==1||remote(matches[0]))throw Error('configured local model not available');
  const show=await http.json('show',{model},signal);
  if(!obj(show)||remote(show)||!Array.isArray(show.capabilities)||!show.capabilities.includes('completion'))throw Error('text completion not discovered');
  return {descriptor,capabilityIds:[...capabilities]};
 }
 async function cleanup(r:Run){r.abort.abort();await r.source.return(undefined).catch(()=>{});}
 return {descriptor,ports:{
  discovery:{inspect},
  activation:{async activate(a:Activation,signal:AbortSignal){
   if(disposed||quarantined||activating||lease||signal.aborted||a.schemaVersion!=='activation/v1'||a.id!==activationId||a.connectorId!==descriptor.id||a.kind!=='attach'||a.transport!=='http'||a.protocol!=='ollama-http'||a.ownership!=='borrowed'||a.lifecycle!=='one-shot')throw Error('Ollama activation rejected');
   activating=true;try{await inspect(signal);if(disposed||signal.aborted)throw Error('activation aborted');lease=randomUUID();return {connectionRef:lease};}finally{activating=false;}
  },async release(ref:string){
   if(ref!==lease||lease===null)throw Error('unknown connection');
   if(run&&!run.complete)throw Error('unconfirmed execution; dispose required');
   if(run)await cleanup(run);run=null;lease=null;
  }},
  invocation:{async start(request:Invocation,signal:AbortSignal){
   const b=request.binding;
   if(disposed||quarantined||!lease||run||signal.aborted||request.schemaVersion!=='invocation/v1'||b.schemaVersion!=='execution-binding/v1'||b.connectorId!==descriptor.id||b.activationId!==activationId||b.engineId!=='ollama'||b.modelId!==model||b.sessionRef!==null||b.accountRef!==null||request.use.authentication!=='none'||request.use.billing!=='local'||request.use.purpose!=='model-inference'||request.contextRefs.length!==0||request.requiredCapabilities.some(c=>!(capabilities as readonly string[]).includes(c))||typeof request.prompt!=='string'||!request.prompt.trim()||Buffer.byteLength(request.prompt)>262144||typeof request.id!=='string'||!request.id)throw Error('unsupported Ollama invocation');
   const abort=new AbortController();const source=http.ndjson('chat',{model,messages:[{role:'user',content:request.prompt}],stream:true},AbortSignal.any([signal,abort.signal]));
   const r:Run={id:request.id,abort,source,first:null,reading:false,complete:false};run=r;
   try{const first=await source.next();if(first.done)throw Error('empty Ollama stream');r.first=decode(first.value,model);if(disposed||signal.aborted)throw Error('start aborted');return {executionId:r.id,nativeTurnRef:null};}
   catch(e){quarantined=true;await cleanup(r);throw e;}
  }},
  events:{async *events(id:string,after:number,signal:AbortSignal):AsyncGenerator<Event>{
   const r=run;if(disposed||!r||r.id!==id||r.reading||r.complete||!r.first||after!==2||quarantined)throw Error('Ollama stream not resumable');
   r.reading=true;let seq=after;
   const base=()=>({schemaVersion:'execution-event/v1' as const,executionId:id,seq:++seq,at:new Date().toISOString()});
   const abort=()=>r.abort.abort();signal.addEventListener('abort',abort,{once:true});
   try{
    let chunk=r.first;r.first=null;
    while(true){
     if(signal.aborted||r.abort.signal.aborted)throw Error('Ollama stream aborted');
     if(chunk.text)yield {...base(),kind:'text_delta',text:chunk.text};
     if(signal.aborted||r.abort.signal.aborted)throw Error('Ollama stream aborted');
     if(chunk.done){await cleanup(r);r.complete=true;yield {...base(),kind:'completed'};return;}
     const next=await r.source.next();if(next.done)throw Error('Ollama completion unconfirmed');chunk=decode(next.value,model);
    }
   }finally{signal.removeEventListener('abort',abort);if(!r.complete){quarantined=true;await cleanup(r);}}
  }}
 },async dispose(){disposed=true;quarantined=true;if(run)await cleanup(run);lease=null;}};
}
