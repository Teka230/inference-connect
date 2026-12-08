import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type ServerResponse} from 'node:http';
import {createOllamaConnector} from '../src/ollama.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {createExecutionManager} from '../src/execution-manager.ts';
import {createToolExchange,type ToolDeclaration} from '../src/tools.ts';
import type {Activation,Event,Invocation} from '../src/contracts.ts';
const model='fixture:latest';const signal=()=>new AbortController().signal;
const parameters={type:'object' as const,properties:{room:{type:'string' as const}},required:['room'],additionalProperties:false};
const tools:ToolDeclaration[]=[{name:'get_temperature',description:'Obtenir la température d\'une pièce',parameters}];
const activation:Activation={schemaVersion:'activation/v1',id:'local',connectorId:'ollama',kind:'attach',transport:'http',protocol:'ollama-http',ownership:'borrowed',lifecycle:'one-shot'};
const req:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'ollama',activationId:'local',engineId:'ollama',modelId:model,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'Quel est le niveau de confort thermique de mon appartement ?',contextRefs:[],requiredCapabilities:['output.text','tool.function_call'],use:{trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'},tools};
const policy=async(request:Invocation)=>({schemaVersion:'usage-policy/v1' as const,id:'fixture-policy',bindingFingerprint:request.binding.fingerprint,context:request.use,decision:'allowed' as const,source:'https://example.invalid/fixture',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[] as string[]});
async function fixture(chat:(res:ServerResponse,body:unknown)=>void,fn:(port:number,hits:()=>number)=>Promise<void>,opts:{tools?:boolean;thinking?:boolean}={}){
 let hits=0;const server=createServer((r,s)=>{
  if(r.url==='/api/tags'){s.setHeader('content-type','application/json');s.end(JSON.stringify({models:[{name:model,model}]}));return;}
  if(r.url==='/api/show'){r.resume();s.setHeader('content-type','application/json');s.end(JSON.stringify({capabilities:['completion',...(opts.tools?['tools']:[]),...(opts.thinking?['thinking']:[])],...(opts.thinking?{thinking:{values:['low','high'],default:'low'}}:{})}));return;}
  if(r.url==='/api/chat'){hits++;let b='';r.on('data',x=>b+=x);r.on('end',()=>{s.setHeader('content-type','application/x-ndjson');chat(s,JSON.parse(b));});return;}
  s.writeHead(404);s.end();
 });
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try{const addr=server.address();if(!addr||typeof addr==='string')throw Error('address');await fn(addr.port,()=>hits);}finally{await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});}
}
const frame=(message:unknown,done=true)=>JSON.stringify({model,message,done,done_reason:'stop'})+'\n';
test('tool capability is advertised only when the fixture declares it, and an undeclared model receives no chat',async()=>{
 await fixture(res=>res.end(),async(port,hits)=>{const c=createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
  assert.equal((await c.ports.discovery.inspect(signal())).capabilityIds.includes('tool.function_call'),false);
  const lease=await c.ports.activation.activate(activation,signal());
  await assert.rejects(c.ports.invocation.start(req,signal()),/unsupported Ollama capability/);
  assert.equal(hits(),0);await c.ports.activation.release(lease.connectionRef);await c.dispose();
 });
});
test('a simulated tool proposal is streamed and replayed only after the host reports a result',async()=>{
 const bodies:unknown[]=[];let turn=0;
 await fixture((res,body)=>{bodies.push(body);turn+=1;
  if(turn===1)res.end(frame({role:'assistant',content:'',tool_calls:[{id:'call-001',type:'function',function:{name:'get_temperature',arguments:{room:'living-room'}}}]}));
  else res.end(frame({role:'assistant',content:'22.8 °C, confortable.'}));
 },async(port,hits)=>{
  const c=createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
  const registry=createConnectorRegistry();registry.register(c);const manager=createExecutionManager(registry,policy);
  const exchange=createToolExchange(tools,{policy:'always_ask'},{maxCalls:4,maxIterations:2,allowParallel:false});
  try{
   assert.ok((await c.ports.discovery.inspect(signal())).capabilityIds.includes('tool.function_call'));
   assert.equal((await manager.start(req,activation,signal())).state,'running');
   const first:Event[]=[];for await(const event of manager.stream('r',signal()))first.push(event);
   assert.deepEqual(first.map(event=>event.kind),['tool_calls','completed']);
   const proposal=first[0].kind==='tool_calls'?first[0].calls:[];
   assert.equal(exchange.propose(proposal)[0].status,'awaiting_approval');
   assert.equal(exchange.decide('call-001','approve').status,'authorized');
   assert.notEqual(exchange.calls()[0].status,'completed');
   exchange.begin('call-001');exchange.succeed('call-001',{temperature:22.8,unit:'celsius'});
   const follow=exchange.reinject();
   assert.equal(manager.status('r').state,'completed');await manager.release('r');
   const second:Invocation={...req,id:'r2',toolFollowUp:follow};
   assert.equal((await manager.start(second,activation,signal())).state,'running');
   const events:Event[]=[];for await(const event of manager.stream('r2',signal()))events.push(event);
   assert.deepEqual(events.map(event=>event.kind),['text_delta','completed']);
   assert.equal(hits(),2);
   assert.deepEqual((bodies[0] as {tools:unknown}).tools,[{type:'function',function:{name:tools[0].name,description:tools[0].description,parameters}}]);
   const replay=(bodies[1] as {messages:{role:string;content:string;tool_name?:string;tool_calls?:unknown}[]}).messages;
   assert.deepEqual(replay.map(message=>message.role),['user','assistant','tool']);
   assert.deepEqual(replay[1].tool_calls,[{function:{name:'get_temperature',arguments:{room:'living-room'}}}]);
   assert.equal(replay[2].tool_name,'get_temperature');
   assert.deepEqual(JSON.parse(replay[2].content),{callId:'call-001',status:'completed',result:{temperature:22.8,unit:'celsius'}});
   await manager.release('r2');
  }finally{await c.dispose();}
 },{tools:true});
});
test('malformed or undeclared tool calls do not complete, and thinking remains a separate stream',async()=>{
 const badArguments={role:'assistant',content:'',tool_calls:[{function:{name:'get_temperature',arguments:{room:1}}}]};
 await fixture(res=>res.end(frame(badArguments)),async(port,hits)=>{
  const c=createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
  await c.ports.activation.activate(activation,signal());
  await assert.rejects(c.ports.invocation.start(req,signal()),/invalid Ollama tool call/);
  await assert.rejects(c.ports.invocation.start(req,signal()));
  assert.equal(hits(),1);await c.dispose();
 },{tools:true});
 const undeclared:Invocation={...req,requiredCapabilities:['output.text']};
 delete undeclared.tools;
 const unexpected={role:'assistant',content:'',tool_calls:[{function:{name:'get_temperature',arguments:{room:'living-room'}}}]};
 await fixture(res=>res.end(frame(unexpected)),async(port,hits)=>{
  const c=createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
  await c.ports.activation.activate(activation,signal());
  await assert.rejects(c.ports.invocation.start(undeclared,signal()),/unsupported Ollama output/);
  assert.equal(hits(),1);await c.dispose();
 },{tools:true});
 const traced={role:'assistant',content:'',thinking:'confirm',tool_calls:[{id:'call-001',function:{name:'get_temperature',arguments:'{"room":"living-room"}'}}]};
 await fixture((res,body)=>{
  assert.equal((body as {think?:string}).think,'high');
  res.write(JSON.stringify({model,message:{role:'assistant',content:'Je vérifie.',thinking:'lookup'},done:false})+'\n');
  res.end(frame(traced));
 },async port=>{
  const c=createOllamaConnector({activationId:'local',model,port,localOnlyConfirmed:true,timeoutMs:2000});
  const registry=createConnectorRegistry();registry.register(c);const manager=createExecutionManager(registry,policy);
  const tracedRequest:Invocation={...req,requiredCapabilities:['tool.function_call','model.reasoning_effort'],controls:{reasoning:'high'}};
  try{
   await manager.start(tracedRequest,activation,signal());
   const events:Event[]=[];for await(const event of manager.stream('r',signal()))events.push(event);
   assert.deepEqual(events.map(event=>event.kind),['reasoning_delta','text_delta','reasoning_delta','tool_calls','completed']);
   assert.equal(events[3].kind==='tool_calls'&&events[3].calls[0].arguments.room,'living-room');
   await manager.release('r');
  }finally{await c.dispose();}
 },{tools:true,thinking:true});
});
