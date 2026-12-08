import {randomUUID} from 'node:crypto';
import type {Activation,ConnectorDescriptor,Event,Invocation,GenerationUsage,ReasoningValue} from './contracts.ts';
import type {Connector} from './sdk.ts';
import {createLocalHttpTransport} from './http-transport.ts';
import {parseInvocation} from './validation.ts';
import {buildOllamaMessages} from './ollama-messages.ts';
import {availableGenerationModes,buildOllamaGenerate,normalizeGenerateFrame} from './ollama-generate.ts';
import {createOutputVerifier} from './structured-output.ts';
import {readOllamaThinking,requireOllamaThinking} from './ollama-thinking.ts';
import {createOllamaOptions,readDeclaredContext,type OllamaLimits} from './ollama-options.ts';
import {ollamaToolSpecs,readOllamaToolCalls} from './ollama-tools.ts';
import type {ToolCall,ToolDeclaration} from './tools.ts';
export interface OllamaConfig {activationId:string;model:string;port?:number;timeoutMs?:number;localOnlyConfirmed:true;limits?:OllamaLimits}
const capabilities=['input.text','output.text','execution.streaming','output.json','output.json_schema'] as const;
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const remote=(x:Record<string,unknown>)=>Boolean(x.remote_host||x.remote_model);
type Chunk={text:string;thinking:string;done:boolean;finishReason:string|null;usage:GenerationUsage;calls:ToolCall[]};
const usageFields={prompt_eval_count:'inputTokens',prompt_eval_cached_count:'cachedInputTokens',eval_count:'outputTokens',total_duration:'totalDurationNs',load_duration:'loadDurationNs',prompt_eval_duration:'inputDurationNs',eval_duration:'outputDurationNs'} as const;
function decode(raw:unknown,model:string,requested:ReasoningValue|undefined,route:'chat'|'generate',catalog:readonly ToolDeclaration[]|null):Chunk{
 if(route==='generate')raw=normalizeGenerateFrame(raw);
 if(!obj(raw)||raw.error!==undefined||raw.model!==model||typeof raw.done!=='boolean'||!obj(raw.message)||raw.message.role!=='assistant'||typeof raw.message.content!=='string'||raw.message.content.length>262144)throw Error('invalid Ollama chat frame');
 const images=raw.message.images;if(images!==undefined&&images!==null&&(!Array.isArray(images)||images.length!==0))throw Error('unsupported Ollama output');
 const calls=route==='chat'?readOllamaToolCalls(raw.message,catalog):[];
 const thinking=raw.message.thinking;
 if(thinking!==undefined&&(typeof thinking!=='string'||thinking.length>262144))throw Error('invalid Ollama thinking frame');
 if(requested===false&&thinking)throw Error('Ollama emitted thinking despite exact off request');
 const finish=raw.done_reason;
 if(finish!==undefined&&(typeof finish!=='string'||finish.length>1024))throw Error('invalid Ollama finish reason');
 const usage:GenerationUsage={};
 for(const [native,key] of Object.entries(usageFields)){const value=raw[native];if(value!==undefined){if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw Error('invalid Ollama usage');usage[key]=value;}}
 return {text:raw.message.content,thinking:thinking??'',done:raw.done,finishReason:finish||null,usage,calls};
}
/** Local-only text adapter for an already-running, host-verified daemon. Tool frames are proposals only: this adapter never executes them. No native session or control port. */
export function createOllamaConnector(config:OllamaConfig):Connector & {dispose():Promise<void>} {
 const {activationId,model}=config;
 if(!/^[a-zA-Z0-9._-]{1,128}$/.test(activationId)||typeof model!=='string'||!/^[a-zA-Z0-9._/-]+:[a-zA-Z0-9._-]+$/.test(model)||model.length>256||/(?:^|[:_-])cloud(?:$|[:_-])/i.test(model)||config.localOnlyConfirmed!==true)throw Error('invalid Ollama config');
 const optionsFor=createOllamaOptions(config.limits);
 const http=createLocalHttpTransport({port:config.port??11434,timeoutMs:config.timeoutMs??120000,maxRequestBytes:4194304,routes:[{id:'tags',method:'GET',path:'/api/tags',response:'json'},{id:'show',method:'POST',path:'/api/show',response:'json'},{id:'chat',method:'POST',path:'/api/chat',response:'ndjson'},{id:'generate',method:'POST',path:'/api/generate',response:'ndjson'}]});
 const descriptor:ConnectorDescriptor=Object.freeze({schemaVersion:'connector/v1',id:'ollama',version:'0.1.0',ports:Object.freeze(['discovery','activation','invocation','events'] as const)});
 type Run={id:string;abort:AbortController;source:AsyncGenerator<unknown>;first:Chunk|null;reading:boolean;complete:boolean;requested:ReasoningValue|undefined;route:'chat'|'generate';catalog:readonly ToolDeclaration[]|null;verifier?:ReturnType<typeof createOutputVerifier>};
 let lease:string|null=null,activating=false,starting=false,disposed=false,quarantined=false,run:Run|null=null;
 async function inspect(signal:AbortSignal){
  const tags=await http.json('tags',undefined,signal);
  if(!obj(tags)||!Array.isArray(tags.models)||tags.models.length>2048)throw Error('invalid Ollama inventory');
  const matches=tags.models.filter(m=>obj(m)&&m.name===model&&m.model===model);
  if(matches.length!==1||remote(matches[0]))throw Error('configured local model not available');
  const show=await http.json('show',{model},signal);
  if(!obj(show)||remote(show)||!Array.isArray(show.capabilities)||!show.capabilities.includes('completion'))throw Error('text completion not discovered');
  const reasoningControls=readOllamaThinking(show);
  const thinking=reasoningControls.state==='known'?reasoningControls.values!.some(v=>v!==false):show.capabilities.includes('thinking');
  const ids:string[]=[...capabilities];if(show.capabilities.includes('tools'))ids.push('tool.function_call');if(show.capabilities.includes('vision'))ids.push('input.image');if(thinking)ids.push('model.reasoning');
  if(thinking&&reasoningControls.state==='known'&&reasoningControls.values!.some(v=>typeof v==='string'))ids.push('model.reasoning_effort');
  return {descriptor,capabilityIds:ids,reasoningControls,declaredContextTokens:readDeclaredContext(show),generationModes:availableGenerationModes(show.capabilities),nativeCapabilities:[...show.capabilities]};
 }
 async function cleanup(r:Run){r.verifier=undefined;r.abort.abort();await r.source.return(undefined).catch(()=>{});}
 return {descriptor,ports:{
  discovery:{inspect},
  activation:{async activate(a:Activation,signal:AbortSignal){
   if(disposed||quarantined||activating||lease||signal.aborted||a.schemaVersion!=='activation/v1'||a.id!==activationId||a.connectorId!==descriptor.id||a.kind!=='attach'||a.transport!=='http'||a.protocol!=='ollama-http'||a.ownership!=='borrowed'||a.lifecycle!=='one-shot')throw Error('Ollama activation rejected');
   activating=true;try{await inspect(signal);if(disposed||signal.aborted)throw Error('activation aborted');lease=randomUUID();return {connectionRef:lease};}finally{activating=false;}
  },async release(ref:string){
   if(ref!==lease||lease===null)throw Error('unknown connection');
   if(starting||run&&!run.complete)throw Error('unconfirmed execution; dispose required');
   if(run)await cleanup(run);run=null;lease=null;
  }},
  invocation:{async start(input:Invocation,signal:AbortSignal){
   const request=parseInvocation(input);const b=request.binding;
   if(request.embedding)throw Error('use the embedding connector for embeddings');
   if(disposed||quarantined||!lease||run||starting||signal.aborted||request.schemaVersion!=='invocation/v1'||b.schemaVersion!=='execution-binding/v1'||b.connectorId!==descriptor.id||b.activationId!==activationId||b.engineId!=='ollama'||b.modelId!==model||b.sessionRef!==null||b.accountRef!==null||request.use.authentication!=='none'||request.use.billing!=='local'||request.use.purpose!=='model-inference'||request.contextRefs.length!==0||typeof request.prompt!=='string'||!request.prompt.trim()||Buffer.byteLength(request.prompt)>262144||typeof request.id!=='string'||!request.id)throw Error('unsupported Ollama invocation');
   if(request.requiredCapabilities.includes('input.image')&&!request.images)throw Error('explicit image input required');
   const requested=request.controls?.reasoning;
   const route=request.generation?'generate' as const:'chat' as const;
   const verifier=request.outputFormat?createOutputVerifier(request.outputFormat):undefined;
   if(request.requiredCapabilities.includes('output.json_schema')&&request.outputFormat?.kind!=='json_schema'||request.requiredCapabilities.includes('output.json')&&!verifier)throw Error('explicit output format required');
   let options:ReturnType<typeof optionsFor>;
   let inputFields:Record<string,unknown>;
   starting=true;try{
    const discovered=await inspect(signal);
    if(request.images&&!discovered.nativeCapabilities.includes('vision'))throw Error('model does not advertise vision');
    if(request.requiredCapabilities.some(c=>!discovered.capabilityIds.includes(c)))throw Error('unsupported Ollama capability');
    if(requested!==undefined)requireOllamaThinking(discovered.reasoningControls,requested);
    options=optionsFor(request.controls,discovered.declaredContextTokens);
    inputFields=request.generation?{...buildOllamaGenerate(request.prompt,request.generation,request.conversation,discovered.nativeCapabilities),...(request.images?{images:request.images.map(image=>image.dataBase64)}:{})}:{messages:buildOllamaMessages(request),...(request.tools?{tools:ollamaToolSpecs(request.tools)}:{})};
    if(disposed||signal.aborted||!lease)throw Error('start aborted');
   }finally{starting=false;}
   const abort=new AbortController();const source=http.ndjson(route,{model,...inputFields,stream:true,...(verifier?{format:verifier.nativeFormat}:{}),...(options?{options}:{}),...(requested!==undefined&&requested!==null?{think:requested}:{})},AbortSignal.any([signal,abort.signal]));
   const catalog=request.tools??null;const r:Run={id:request.id,abort,source,first:null,reading:false,complete:false,requested,route,catalog,verifier};run=r;
   try{const first=await source.next();if(first.done)throw Error('empty Ollama stream');r.first=decode(first.value,model,requested,route,catalog);if(disposed||signal.aborted)throw Error('start aborted');return {executionId:r.id,nativeTurnRef:null};}
   catch(e){quarantined=true;await cleanup(r);throw e;}
  }},
  events:{async *events(id:string,after:number,signal:AbortSignal):AsyncGenerator<Event>{
   const r=run;if(disposed||!r||r.id!==id||r.reading||r.complete||!r.first||after!==2||quarantined)throw Error('Ollama stream not resumable');
   r.reading=true;let seq=after;let thinkingObserved=false;const verifier=r.verifier;const calls:ToolCall[]=[];const seen=new Set<string>();
   const base=()=>({schemaVersion:'execution-event/v1' as const,executionId:id,seq:++seq,at:new Date().toISOString()});
   const abort=()=>r.abort.abort();signal.addEventListener('abort',abort,{once:true});
   try{
    let chunk=r.first;r.first=null;
    while(true){
     if(signal.aborted||r.abort.signal.aborted)throw Error('Ollama stream aborted');
     if(chunk.thinking){thinkingObserved=true;yield {...base(),kind:'reasoning_delta',text:chunk.thinking};}
     if(signal.aborted||r.abort.signal.aborted)throw Error('Ollama stream aborted');
     if(chunk.text){verifier?.push(chunk.text);yield {...base(),kind:'text_delta',text:chunk.text};}
     if(signal.aborted||r.abort.signal.aborted)throw Error('Ollama stream aborted');
     for(const call of chunk.calls){if(seen.has(call.callId)||calls.length===16)throw Error('invalid Ollama tool call');seen.add(call.callId);calls.push(call);}
     if(chunk.done){if(calls.length)yield {...base(),kind:'tool_calls',calls:structuredClone(calls)};const outputValidation=verifier?.finish(chunk.finishReason);await cleanup(r);r.complete=true;yield {...base(),kind:'completed',result:{servedModel:model,finishReason:chunk.finishReason,usage:chunk.usage,reasoningTraceObserved:thinkingObserved,...(outputValidation?{outputValidation}:{})}};return;}
     const next=await r.source.next();if(next.done)throw Error('Ollama completion unconfirmed');chunk=decode(next.value,model,r.requested,r.route,r.catalog);
    }
   }finally{signal.removeEventListener('abort',abort);if(!r.complete){quarantined=true;await cleanup(r);}}
  }}
 },async dispose(){disposed=true;quarantined=true;if(run)await cleanup(run);lease=null;}};
}
