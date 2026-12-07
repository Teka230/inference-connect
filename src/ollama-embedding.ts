import {randomUUID} from 'node:crypto';
import type {Activation,ConnectorDescriptor,Event,Invocation} from './contracts.ts';
import type {Connector} from './sdk.ts';
import {parseInvocation} from './validation.ts';
import {embeddingInputs,decodeOllamaEmbeddings,type EmbeddingBatch} from './embedding.ts';
import {createLocalHttpTransport} from './http-transport.ts';
export interface OllamaEmbeddingConfig {activationId:string;model:string;port?:number;timeoutMs?:number;localOnlyConfirmed:true}
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const remote=(v:Record<string,unknown>)=>Boolean(v.remote_host||v.remote_model);
const ids=['input.text','output.embedding'] as const;
/** Separate connector identity permits chat and embedding models in the same SDK registry. */
export function createOllamaEmbeddingConnector(config:OllamaEmbeddingConfig):Connector & {dispose():Promise<void>}{
 const {activationId,model}=config;
 if(!/^[a-zA-Z0-9._-]{1,128}$/.test(activationId)||typeof model!=='string'||!/^[a-zA-Z0-9._/-]+:[a-zA-Z0-9._-]+$/.test(model)||model.length>256||/(?:^|[:_-])cloud(?:$|[:_-])/i.test(model)||config.localOnlyConfirmed!==true)throw Error('invalid Ollama embedding config');
 const http=createLocalHttpTransport({port:config.port??11434,timeoutMs:config.timeoutMs??120000,routes:[{id:'tags',method:'GET',path:'/api/tags',response:'json'},{id:'show',method:'POST',path:'/api/show',response:'json'},{id:'embed',method:'POST',path:'/api/embed',response:'json'}]});
 const descriptor:ConnectorDescriptor=Object.freeze({schemaVersion:'connector/v1',id:'ollama-embedding',version:'0.1.0',ports:Object.freeze(['discovery','activation','invocation','events'] as const)});
 type Run={id:string;batch:EmbeddingBatch|null;complete:boolean};
 let lease:string|null=null,activating=false,disposed=false,quarantined=false,run:Run|null=null,starting:AbortController|null=null;
 async function inspect(signal:AbortSignal){
  const tags=await http.json('tags',undefined,signal);
  if(!obj(tags)||!Array.isArray(tags.models)||tags.models.length>2048)throw Error('invalid Ollama inventory');
  const matches=tags.models.filter(m=>obj(m)&&m.name===model&&m.model===model);
  if(matches.length!==1||remote(matches[0]))throw Error('configured local embedding model not available');
  const show=await http.json('show',{model},signal);
  if(!obj(show)||remote(show)||!Array.isArray(show.capabilities)||!show.capabilities.includes('embedding'))throw Error('embedding capability not discovered');
  return {descriptor,capabilityIds:[...ids]};
 }
 return {descriptor,ports:{discovery:{inspect},activation:{async activate(a:Activation,signal:AbortSignal){
  if(disposed||quarantined||activating||lease||signal.aborted||a.schemaVersion!=='activation/v1'||a.id!==activationId||a.connectorId!==descriptor.id||a.kind!=='attach'||a.transport!=='http'||a.protocol!=='ollama-http'||a.ownership!=='borrowed'||a.lifecycle!=='one-shot')throw Error('embedding activation rejected');
  activating=true;try{await inspect(signal);if(disposed||signal.aborted)throw Error('activation aborted');lease=randomUUID();return {connectionRef:lease};}finally{activating=false;}
 },async release(ref:string){if(!lease||ref!==lease||starting||run&&!run.complete)throw Error('embedding release rejected');lease=null;run=null;}},
 invocation:{async start(input:Invocation,signal:AbortSignal){
  const r=parseInvocation(input),b=r.binding;
  if(disposed||quarantined||!lease||starting||run||signal.aborted||!r.embedding||b.connectorId!==descriptor.id||b.activationId!==activationId||b.engineId!=='ollama'||b.modelId!==model||b.sessionRef!==null||b.accountRef!==null||r.use.authentication!=='none'||r.use.billing!=='local'||r.use.purpose!=='model-inference'||r.contextRefs.length!==0||r.requiredCapabilities.some(c=>!(ids as readonly string[]).includes(c)))throw Error('unsupported embedding invocation');
  const inputs=embeddingInputs(r.prompt,r.embedding);const ac=new AbortController();starting=ac;let dispatched=false;
  try{
   const combined=AbortSignal.any([signal,ac.signal]);await inspect(combined);
   if(disposed||combined.aborted||!lease)throw Error('embedding start aborted');
   dispatched=true;
   const raw=await http.json('embed',{model,input:inputs.length===1?inputs[0]:inputs,truncate:r.embedding.truncate??false,...(r.embedding.dimensions!==undefined?{dimensions:r.embedding.dimensions}:{})},combined);
   const batch=decodeOllamaEmbeddings(raw,model,inputs.length,r.embedding.dimensions);
   if(disposed||combined.aborted)throw Error('embedding start aborted');
   run={id:r.id,batch,complete:false};return {executionId:r.id,nativeTurnRef:null};
  }catch(e){if(dispatched)quarantined=true;throw e;}finally{starting=null;}
 }},events:{async *events(id:string,after:number,signal:AbortSignal):AsyncGenerator<Event>{
  const r=run;if(disposed||quarantined||!r||r.id!==id||r.complete||!r.batch||after!==2)throw Error('embedding result unavailable');
  if(signal.aborted){quarantined=true;r.batch=null;throw Error('embedding consumption aborted');}
  const embedding=r.batch;r.batch=null;r.complete=true;
  yield {schemaVersion:'execution-event/v1',executionId:id,seq:3,at:new Date().toISOString(),kind:'completed',embedding};
 }}},async dispose(){disposed=true;quarantined=true;starting?.abort();run=null;lease=null;}};
}
