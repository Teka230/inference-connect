import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type ServerResponse} from 'node:http';
import {createOllamaConnector} from '../src/ollama.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import type {Activation,Invocation,Event} from '../src/contracts.ts';
const model='fixture:latest';
const signal=()=>new AbortController().signal;
const activation:Activation={schemaVersion:'activation/v1',id:'local',connectorId:'ollama',kind:'attach',transport:'http',protocol:'ollama-http',ownership:'borrowed',lifecycle:'one-shot'};
const req:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'ollama',activationId:'local',engineId:'ollama',modelId:model,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'prefix',contextRefs:[],requiredCapabilities:['output.text'],use:{trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'}};
async function fixture(insert:boolean,generate:(res:ServerResponse,body:unknown)=>void,fn:(port:number,hits:string[])=>Promise<void>){
 const hits:string[]=[];const server=createServer((r,s)=>{
  if(r.url==='/api/tags'){s.setHeader('content-type','application/json');s.end(JSON.stringify({models:[{name:model,model}]}));return;}
  if(r.url==='/api/show'){r.resume();s.setHeader('content-type','application/json');s.end(JSON.stringify({capabilities:['completion','thinking',...(insert?['insert']:[])],thinking:{values:[true,false],default:true}}));return;}
  if(r.url==='/api/generate'||r.url==='/api/chat'){hits.push(r.url);let b='';r.on('data',x=>b+=x);r.on('end',()=>{s.setHeader('content-type','application/x-ndjson');generate(s,JSON.parse(b));});return;}
  s.writeHead(404);s.end();
 });await new Promise<void>((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
 try{const a=server.address();if(!a||typeof a==='string')throw Error('address');await fn(a.port,hits);}finally{await new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();});}
}
const frame=(response:string,done:boolean,extra:Record<string,unknown>={})=>JSON.stringify({model,response,done,...extra})+'\n';
const connector=(port:number)=>createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
test('completion route through manager preserves system, options, reasoning and JSON verdict',async()=>{
 let body:unknown;
 await fixture(false,(s,b)=>{body=b;s.write(frame('{"x":',false,{thinking:'trace'}));s.end(frame('1}',true,{done_reason:'stop',eval_count:3}));},async(port,hits)=>{
  const c=connector(port);const registry=createConnectorRegistry();registry.register(c);
  const m=createExecutionManager(registry,async r=>({schemaVersion:'usage-policy/v1',id:'fixture-policy',bindingFingerprint:r.binding.fingerprint,context:r.use,decision:'allowed',source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]}));
  try{const request:Invocation={...req,generation:{mode:'completion'},conversation:{system:'system'},controls:{reasoning:true,temperature:0},outputFormat:{kind:'json'},requiredCapabilities:['output.json']};
   assert.equal((await m.start(request,activation,signal())).state,'running');const events:Event[]=[];for await(const e of m.stream('r',signal()))events.push(e);
   assert.deepEqual(events.map(e=>e.kind),['reasoning_delta','text_delta','text_delta','completed']);assert.equal(m.status('r').generationResult?.outputValidation,'valid');assert.equal(m.status('r').generationResult?.usage.outputTokens,3);
   assert.deepEqual(body,{model,prompt:'prefix',system:'system',stream:true,format:'json',options:{temperature:0},think:true});assert.deepEqual(hits,['/api/generate']);await m.release('r');
  }finally{await c.dispose();}
 });
});
test('infill capability gates exact suffix and raw mode uses no template',async()=>{
 const bodies:unknown[]=[];
 await fixture(true,(s,b)=>{bodies.push(b);s.end(frame('inserted',true,{done_reason:'stop'}));},async(port,hits)=>{
  const c=connector(port);try{assert.deepEqual((await c.ports.discovery.inspect(signal())).generationModes,['completion','raw','infill']);
   for(const generation of [{mode:'infill',suffix:';\n'},{mode:'raw'}] as const){const lease=await c.ports.activation.activate(activation,signal());await c.ports.invocation.start({...req,generation},signal());for await(const _ of c.ports.events.events('r',2,signal())){}await c.ports.activation.release(lease.connectionRef);}
   assert.deepEqual(bodies,[{model,prompt:'prefix',suffix:';\n',stream:true},{model,prompt:'prefix',raw:true,stream:true}]);assert.deepEqual(hits,['/api/generate','/api/generate']);
  }finally{await c.dispose();}
 });
});
test('infill without insert, raw plus system, history and oversized suffix dispatch no inference',async()=>{
 await fixture(false,s=>s.end(),async(port,hits)=>{
  const c=connector(port);try{const lease=await c.ports.activation.activate(activation,signal());
   const invalid=[{...req,generation:{mode:'infill',suffix:'x'}},{...req,generation:{mode:'raw'},conversation:{system:'hidden'}},{...req,generation:{mode:'completion'},conversation:{history:[{role:'user',content:'u'},{role:'assistant',content:'a'}]}},{...req,generation:{mode:'infill',suffix:'é'.repeat(131072)}}];
   for(const request of invalid)await assert.rejects(c.ports.invocation.start(request as Invocation,signal()));
   assert.deepEqual(hits,[]);await c.ports.activation.release(lease.connectionRef);
  }finally{await c.dispose();}
 });
});
test('wrong model and truncated generate do not complete or silently fall back to chat',async()=>{
 for(const wrong of [true,false])await fixture(false,s=>s.end(wrong?frame('bad',true,{model:'wrong:latest'}):frame('partial',false)),async(port,hits)=>{
  const c=connector(port);try{await c.ports.activation.activate(activation,signal());const request:Invocation={...req,generation:{mode:'raw'}};
   if(wrong)await assert.rejects(c.ports.invocation.start(request,signal()));
   else{await c.ports.invocation.start(request,signal());const events:Event[]=[];await assert.rejects(async()=>{for await(const e of c.ports.events.events('r',2,signal()))events.push(e);});assert.deepEqual(events.map(e=>e.kind),['text_delta']);}
   await assert.rejects(c.ports.invocation.start(request,signal()));assert.deepEqual(hits,['/api/generate']);
  }finally{await c.dispose();}
 });
});
