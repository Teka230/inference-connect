import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type ServerResponse} from 'node:http';
import {createOllamaConnector} from '../src/ollama.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import type {Activation,Invocation,Event} from '../src/contracts.ts';
import type {OutputFormat} from '../src/structured-output.ts';
const model='fixture:latest';
const signal=()=>new AbortController().signal;
const activation:Activation={schemaVersion:'activation/v1',id:'local',connectorId:'ollama',kind:'attach',transport:'http',protocol:'ollama-http',ownership:'borrowed',lifecycle:'one-shot'};
const req:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'ollama',activationId:'local',engineId:'ollama',modelId:model,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'Return JSON',contextRefs:[],requiredCapabilities:['output.json_schema'],use:{trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'}};
const format:OutputFormat={kind:'json_schema',schema:{type:'object',properties:{pose:{type:'string',enum:['idle','waving']}},required:['pose'],additionalProperties:false}};
async function fixture(chat:(res:ServerResponse,body:unknown)=>void,fn:(port:number,hits:()=>number)=>Promise<void>){
 let hits=0;const server=createServer((r,s)=>{
  if(r.url==='/api/tags'){s.setHeader('content-type','application/json');s.end(JSON.stringify({models:[{name:model,model}]}));return;}
  if(r.url==='/api/show'){r.resume();s.setHeader('content-type','application/json');s.end(JSON.stringify({capabilities:['completion','thinking'],thinking:{values:[true,false],default:true}}));return;}
  if(r.url==='/api/chat'){hits++;let b='';r.on('data',x=>b+=x);r.on('end',()=>{s.setHeader('content-type','application/x-ndjson');chat(s,JSON.parse(b));});return;}
  s.writeHead(404);s.end();
 });await new Promise<void>((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
 try{const a=server.address();if(!a||typeof a==='string')throw Error('address');await fn(a.port,()=>hits);}finally{await new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();});}
}
function frame(content:string,done:boolean,reason?:string,thinking?:string){return JSON.stringify({model,message:{role:'assistant',content,...(thinking?{thinking}:{})},done,...(reason?{done_reason:reason}:{})})+'\n';}
const connector=(port:number)=>createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
test('structured format reaches Ollama and final verdict reaches manager; thinking excluded',async()=>{
 let body:unknown;
 await fixture((s,b)=>{body=b;s.write(frame('{"pose":',false,undefined,'not JSON'));s.end(frame('"waving"}',true,'stop'));},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);
  const m=createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'fixture-policy',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
  try{assert.equal((await m.start({...req,outputFormat:format,controls:{reasoning:true}},activation,signal())).state,'running');const events:Event[]=[];for await(const e of m.stream('r',signal()))events.push(e);assert.deepEqual(events.map(e=>e.kind),['reasoning_delta','text_delta','text_delta','completed']);assert.equal(m.status('r').generationResult?.outputValidation,'valid');assert.deepEqual((body as {format:unknown}).format,format.schema);assert.equal(hits(),1);await m.release('r');}finally{await c.dispose();}
 });
});
test('generation completion never masks schema mismatch, invalid JSON or length stop',async()=>{
 for(const [text,reason,verdict,mode] of [['{"pose":"bad"}','stop','schema_mismatch','schema'],['broken','stop','invalid_json','json'],['{"pose":"idle"}','length','incomplete','schema']]){
  await fixture((s,b)=>{if(mode==='json')assert.equal((b as {format:unknown}).format,'json');s.end(frame(text,true,reason));},async(port,hits)=>{
   const c=connector(port);try{const lease=await c.ports.activation.activate(activation,signal());await c.ports.invocation.start({...req,requiredCapabilities:mode==='json'?['output.json']:['output.json_schema'],outputFormat:mode==='json'?{kind:'json'}:format},signal());const events:Event[]=[];for await(const e of c.ports.events.events('r',2,signal()))events.push(e);const end=events.at(-1);assert.equal(end?.kind,'completed');if(end?.kind==='completed')assert.equal(end.result?.outputValidation,verdict);assert.equal(hits(),1);await c.ports.activation.release(lease.connectionRef);}finally{await c.dispose();}
  });
 }
});
test('unsupported schema and missing explicit output format cause zero inference calls',async()=>{
 await fixture(s=>s.end(),async(port,hits)=>{
  const c=connector(port);try{const lease=await c.ports.activation.activate(activation,signal());await assert.rejects(c.ports.invocation.start(req,signal()));await assert.rejects(c.ports.invocation.start({...req,outputFormat:{kind:'json'}},signal()));await assert.rejects(c.ports.invocation.start({...req,outputFormat:{kind:'json_schema',schema:{type:'string',pattern:'.*'}}} as Invocation,signal()));assert.equal(hits(),0);await c.ports.activation.release(lease.connectionRef);}finally{await c.dispose();}
 });
});
