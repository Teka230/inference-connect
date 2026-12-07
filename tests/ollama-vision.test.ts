import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type ServerResponse} from 'node:http';
import {isImageInputs,type ImageInput} from '../src/image-input.ts';
import {createOllamaConnector} from '../src/ollama.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import type {Activation,Invocation,Event} from '../src/contracts.ts';
const png:ImageInput={mimeType:'image/png',dataBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII='};
const red:ImageInput={mimeType:'image/png',dataBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'};
const model='fixture:latest';const signal=()=>new AbortController().signal;
const activation:Activation={schemaVersion:'activation/v1',id:'local',connectorId:'ollama',kind:'attach',transport:'http',protocol:'ollama-http',ownership:'borrowed',lifecycle:'one-shot'};
const req:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'ollama',activationId:'local',engineId:'ollama',modelId:model,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'Describe the image',contextRefs:[],requiredCapabilities:['input.image'],images:[png],use:{trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'}};
async function fixture(vision:boolean,respond:(res:ServerResponse,path:string,body:unknown)=>void,fn:(port:number,hits:string[])=>Promise<void>){
 const hits:string[]=[];const server=createServer((r,s)=>{
  if(r.url==='/api/tags'){s.setHeader('content-type','application/json');s.end(JSON.stringify({models:[{name:model,model}]}));return;}
  if(r.url==='/api/show'){r.resume();s.setHeader('content-type','application/json');s.end(JSON.stringify({capabilities:['completion','thinking',...(vision?['vision']:[])],thinking:{values:[true,false],default:true}}));return;}
  if(r.url==='/api/chat'||r.url==='/api/generate'){const path=r.url;hits.push(path);let body='';r.on('data',x=>body+=x);r.on('end',()=>{s.setHeader('content-type','application/x-ndjson');respond(s,path,JSON.parse(body));});return;}
  s.writeHead(404);s.end();
 });await new Promise<void>((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
 try{const a=server.address();if(!a||typeof a==='string')throw Error('address');await fn(a.port,hits);}finally{await new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();});}
}
const connector=(port:number)=>createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
test('inline images accept canonical bounded PNG bytes and reject paths, URLs, MIME mismatch and malformed input',()=>{
 assert.equal(isImageInputs([png,png]),true);
 for(const invalid of [[],Array(1),[png,png,png,png,png],[{...png,mimeType:'image/jpeg'}],[{...png,dataBase64:'https://example.invalid/x.png'}],[{...png,dataBase64:'/tmp/x.png'}],[{...png,dataBase64:'data:image/png;base64,'+png.dataBase64}],[{...png,dataBase64:png.dataBase64+'\n'}],[{...png,dataBase64:'AAAA'}],[{...png,path:'/tmp/x'}]])assert.equal(isImageInputs(invalid),false);
 const jpeg={mimeType:'image/jpeg',dataBase64:Buffer.from([255,216,255,1,255,217]).toString('base64')};assert.equal(isImageInputs([jpeg]),true); // header-only fixture, not a decodable JPEG
});
test('combined decoded bytes and individual sizes are bounded',()=>{
 const raw=Buffer.concat([Buffer.from(png.dataBase64,'base64'),Buffer.alloc(600000)]);const image={...png,dataBase64:raw.toString('base64')};assert.equal(isImageInputs([image]),true);assert.equal(isImageInputs([image,image]),false);assert.equal(isImageInputs([{...png,dataBase64:Buffer.concat([raw,raw]).toString('base64')}]),false);
});
test('vision chat through manager keeps image order, history, thinking and structured verdict',async()=>{
 let body:unknown;await fixture(true,(s,_path,b)=>{body=b;s.write(JSON.stringify({model,message:{role:'assistant',content:'{"ok":',thinking:'trace'},done:false})+'\n');s.end(JSON.stringify({model,message:{role:'assistant',content:'true}'},done:true,done_reason:'stop'})+'\n');},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);const m=createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'p',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/policy',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
  try{const r:Invocation={...req,images:[png,red],conversation:{system:'Describe only visible features',history:[{role:'user',content:'first'},{role:'assistant',content:'ok'}]},controls:{reasoning:true,temperature:0},outputFormat:{kind:'json'}};
   assert.ok((await c.ports.discovery.inspect(signal())).capabilityIds.includes('input.image'));assert.equal((await m.start(r,activation,signal())).state,'running');const events:Event[]=[];for await(const e of m.stream('r',signal()))events.push(e);assert.deepEqual(events.map(e=>e.kind),['reasoning_delta','text_delta','text_delta','completed']);assert.equal(m.status('r').generationResult?.outputValidation,'valid');assert.deepEqual(body,{model,messages:[{role:'system',content:r.conversation!.system},...r.conversation!.history!,{role:'user',content:r.prompt,images:[png.dataBase64,red.dataBase64]}],stream:true,format:'json',options:{temperature:0},think:true});assert.deepEqual(hits,['/api/chat']);await m.release('r');
  }finally{await c.dispose();}
 });
});
test('completion route passes image bytes at native top level',async()=>{
 let body:unknown;await fixture(true,(s,_path,b)=>{body=b;s.end(JSON.stringify({model,response:'image',done:true,done_reason:'stop'})+'\n');},async(port,hits)=>{
  const c=connector(port);try{const lease=await c.ports.activation.activate(activation,signal());await c.ports.invocation.start({...req,generation:{mode:'completion'}},signal());const events:Event[]=[];for await(const e of c.ports.events.events('r',2,signal()))events.push(e);assert.equal(events.at(-1)?.kind,'completed');assert.deepEqual(body,{model,prompt:req.prompt,images:[png.dataBase64],stream:true});assert.deepEqual(hits,['/api/generate']);await c.ports.activation.release(lease.connectionRef);}finally{await c.dispose();}
 });
});
test('unsupported models and combinations fail before inference, without fallback',async()=>{
 for(const vision of [false,true])await fixture(vision,s=>s.end(),async(port,hits)=>{const c=connector(port);try{const lease=await c.ports.activation.activate(activation,signal());const {images:_,...withoutImages}=req;
  if(!vision)await assert.rejects(c.ports.invocation.start({...req,requiredCapabilities:[]},signal()),/vision/);
  for(const r of [withoutImages,{...req,generation:{mode:'raw'}},{...req,generation:{mode:'infill',suffix:'x'}},{...req,images:[{...png,dataBase64:'bad'}]}])await assert.rejects(c.ports.invocation.start(r as Invocation,signal()));assert.deepEqual(hits,[]);await c.ports.activation.release(lease.connectionRef);
 }finally{await c.dispose();}});
});
