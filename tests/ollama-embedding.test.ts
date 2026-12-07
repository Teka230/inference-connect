import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type ServerResponse} from 'node:http';
import {createOllamaEmbeddingConnector} from '../src/ollama-embedding.ts';
import {createOllamaConnector} from '../src/ollama.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import {embeddingInputs,isEmbeddingOptions,decodeOllamaEmbeddings} from '../src/embedding.ts';
import {parseInvocation,parseEvent} from '../src/validation.ts';
import type {Activation,Invocation,Event} from '../src/contracts.ts';
const model='embed:latest';const signal=()=>new AbortController().signal;
const activation:Activation={schemaVersion:'activation/v1',id:'local-embed',connectorId:'ollama-embedding',kind:'attach',transport:'http',protocol:'ollama-http',ownership:'borrowed',lifecycle:'one-shot'};
const req:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'ollama-embedding',activationId:'local-embed',engineId:'ollama',modelId:model,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'First text',contextRefs:[],requiredCapabilities:['output.embedding'],embedding:{},use:{trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'}};
const policy=async(r:Invocation)=>({schemaVersion:'usage-policy/v1' as const,id:'p',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed' as const,source:'https://example.invalid/policy',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]});
async function fixture(respond:(res:ServerResponse,body:unknown)=>void,fn:(port:number,hits:string[])=>Promise<void>,opts:{capabilities?:string[];remote?:boolean;missing?:boolean}={}){
 const hits:string[]=[];const s=createServer((r,res)=>{
  if(r.url==='/api/tags'){res.setHeader('content-type','application/json');res.end(JSON.stringify({models:opts.missing?[]:[{name:model,model,...(opts.remote?{remote_host:'cloud.example'}:{})}]}));return;}
  if(r.url==='/api/show'){r.resume();res.setHeader('content-type','application/json');res.end(JSON.stringify({capabilities:opts.capabilities??['embedding']}));return;}
  if(r.url==='/api/embed'||r.url==='/api/chat'){hits.push(r.url);let b='';r.on('data',x=>b+=x);r.on('end',()=>{res.setHeader('content-type','application/json');respond(res,JSON.parse(b));});return;}res.writeHead(404);res.end();
 });await new Promise<void>((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});try{const a=s.address();if(!a||typeof a==='string')throw Error('address');await fn(a.port,hits);}finally{await new Promise<void>(r=>{s.close(()=>r());s.closeAllConnections();});}
}
const connector=(port:number)=>createOllamaEmbeddingConnector({activationId:'local-embed',model,port,localOnlyConfirmed:true,timeoutMs:2000});
const reply=(vectors:number[][])=>({model,embeddings:vectors,prompt_eval_count:8,total_duration:90,load_duration:10});
test('embedding options are bounded and incompatible with text-generation controls',()=>{
 for(const x of [{dimensions:0},{dimensions:4097},{dimensions:1.5},{truncate:'false'},{additionalInputs:['']},{additionalInputs:Array(1)},{additionalInputs:Array(32).fill('x')},{additionalInputs:['\0']},{options:{}}])assert.equal(isEmbeddingOptions(x),false);
 assert.deepEqual(embeddingInputs('a',{additionalInputs:['b','c']}),['a','b','c']);assert.throws(()=>embeddingInputs('a',{additionalInputs:['é'.repeat(131072)]}));
 for(const extra of [{controls:{}},{conversation:{}},{outputFormat:{kind:'json'}},{generation:{mode:'raw'}},{images:[]},{contextRefs:['x']}])assert.throws(()=>parseInvocation({...req,...extra}));
});
test('reject wrong model, missing or mismatched vectors, nonfinite values and invalid usage',()=>{
 assert.deepEqual(decodeOllamaEmbeddings(reply([[0.1,-0.2]]),model,1,2),{servedModel:model,dimensions:2,vectors:[[0.1,-0.2]],usage:{inputTokens:8,totalDurationNs:90,loadDurationNs:10}});
 for(const raw of [{...reply([[1,2]]),model:'other:latest'},reply([]),reply([[1]]),reply([[1,2],[3,4]]),reply([[Infinity,2]]),{...reply([[1,2]]),prompt_eval_count:-1},reply([[1,NaN]])])assert.throws(()=>decodeOllamaEmbeddings(raw,model,1,2));
 assert.throws(()=>decodeOllamaEmbeddings(reply([[1,2],[3]]),model,2));assert.throws(()=>decodeOllamaEmbeddings(reply([Array(4097).fill(0)]),model,1));
});
test('single embedding through manager, one atomic result and metadata-only receipt',async()=>{
 let body:unknown;await fixture((res,b)=>{body=b;res.end(JSON.stringify(reply([[0.25,-0.5]])));},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);const m=createExecutionManager(registry,policy);
  try{assert.deepEqual((await c.ports.discovery.inspect(signal())).capabilityIds,['input.text','output.embedding']);assert.equal((await m.start(req,activation,signal())).state,'running');const events:Event[]=[];for await(const e of m.stream('r',signal()))events.push(e);assert.equal(events.length,1);const e=events[0];assert.equal(e.kind,'completed');if(e.kind==='completed')assert.deepEqual(e.embedding?.vectors,[[0.25,-0.5]]);assert.deepEqual(body,{model,input:req.prompt,truncate:false});const receipt=m.status('r');assert.equal(receipt.state,'completed');assert.equal(receipt.servedModel,model);assert.equal(receipt.generationResult,undefined);assert.deepEqual(receipt.embeddingResult,{servedModel:model,dimensions:2,inputCount:1,usage:{inputTokens:8,totalDurationNs:90,loadDurationNs:10},truncateRequested:false});assert.deepEqual(hits,['/api/embed']);await m.release('r');}finally{await c.dispose();}
 });
});
test('batch preserves input/vector order, explicit dimension and truncation choice',async()=>{
 let body:unknown;await fixture((res,b)=>{body=b;res.end(JSON.stringify(reply([[1,0],[0,1]])));},async(port,hits)=>{
  const c=connector(port);try{const lease=await c.ports.activation.activate(activation,signal());await c.ports.invocation.start({...req,embedding:{additionalInputs:['Second text'],dimensions:2,truncate:true}},signal());const events:Event[]=[];for await(const e of c.ports.events.events('r',2,signal()))events.push(e);const end=events[0];assert.equal(end.kind,'completed');if(end.kind==='completed')assert.deepEqual(end.embedding?.vectors,[[1,0],[0,1]]);assert.deepEqual(body,{model,input:['First text','Second text'],dimensions:2,truncate:true});assert.deepEqual(hits,['/api/embed']);await assert.rejects(async()=>{for await(const _ of c.ports.events.events('r',2,signal())){}});await c.ports.activation.release(lease.connectionRef);}finally{await c.dispose();}
 });
});
test('missing, remote and non-embedding models fail before inference',async()=>{
 for(const opts of [{missing:true},{remote:true},{capabilities:['completion']}])await fixture(res=>res.end(),async(port,hits)=>{const c=connector(port);try{await assert.rejects(c.ports.activation.activate(activation,signal()));assert.deepEqual(hits,[]);}finally{await c.dispose();}},opts);
});
test('bad binding, unsupported control, denied policy and missing embedding field cause zero inference',async()=>{
 await fixture(res=>res.end(),async(port,hits)=>{const c=connector(port);const registry=createConnectorRegistry();registry.register(c);try{const m=createExecutionManager(registry,async()=>null);await assert.rejects(m.start(req,activation,signal()));const lease=await c.ports.activation.activate(activation,signal());const {embedding:_,...without}=req;for(const r of [without,{...req,binding:{...req.binding,modelId:'other:latest'}},{...req,controls:{temperature:0}},{...req,requiredCapabilities:['execution.streaming']}])await assert.rejects(c.ports.invocation.start(r,signal()));assert.deepEqual(hits,[]);await c.ports.activation.release(lease.connectionRef);}finally{await c.dispose();}});
});
test('invalid response quarantines the connector, with no silent retry or fallback',async()=>{
 await fixture(res=>res.end(JSON.stringify(reply([[1,2]]))),async(port,hits)=>{const c=connector(port);try{await c.ports.activation.activate(activation,signal());await assert.rejects(c.ports.invocation.start({...req,embedding:{dimensions:3}},signal()));await assert.rejects(c.ports.invocation.start(req,signal()));assert.deepEqual(hits,['/api/embed']);}finally{await c.dispose();}});
});
test('chat and embedding connector identities coexist, chat rejects embedding request',async()=>{
 await fixture(res=>res.end(),async(port,hits)=>{const c=connector(port);const chat=createOllamaConnector({activationId:'chat',model,port,localOnlyConfirmed:true});const registry=createConnectorRegistry();registry.register(c);registry.register(chat);try{assert.equal(registry.list().length,2);const lease=await chat.ports.activation.activate({...activation,id:'chat',connectorId:'ollama'},signal());await assert.rejects(chat.ports.invocation.start({...req,binding:{...req.binding,connectorId:'ollama',activationId:'chat'}},signal()),/embedding connector/);assert.deepEqual(hits,[]);await chat.ports.activation.release(lease.connectionRef);}finally{await c.dispose();await chat.dispose();}},{capabilities:['embedding','completion']});
});
test('manager rejects fake completion with missing embedding, event rejects dual result types',async()=>{
 const c=connector(11434);const end={schemaVersion:'execution-event/v1' as const,executionId:'r',seq:3,at:new Date().toISOString(),kind:'completed' as const};
 const batch=decodeOllamaEmbeddings(reply([[1]]),model,1);assert.throws(()=>parseEvent({...end,embedding:batch,result:{servedModel:model,finishReason:'stop',usage:{},reasoningTraceObserved:false}}));
 const fake={...c,ports:{...c.ports,activation:{async activate(){return {connectionRef:'x'};},async release(){}},invocation:{async start(){return {executionId:'r',nativeTurnRef:null};}},events:{async *events(){yield end;}}}};
 const m=createExecutionManager({get:()=>fake},policy);try{await m.start(req,activation,signal());assert.equal((await m.pump('r',signal())).state,'disconnected');}finally{await c.dispose();}
});
