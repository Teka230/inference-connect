import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type RequestListener} from 'node:http';
import {createLocalHttpTransport,HttpStatusError,type LocalHttpConfig} from '../src/http-transport.ts';
const signal=()=>new AbortController().signal;
const routes=[{id:'tags',path:'/api/tags',method:'GET',response:'json'},{id:'chat',path:'/api/chat',method:'POST',response:'ndjson'}] as const;
async function fixture(handler:RequestListener,fn:(port:number)=>Promise<void>){const s=createServer(handler);await new Promise<void>((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});try{const a=s.address();if(!a||typeof a==='string')throw Error('address');await fn(a.port);}finally{await new Promise<void>(r=>{s.close(()=>r());s.closeAllConnections();});}}
async function collect(s:AsyncIterable<unknown>){const a:unknown[]=[];for await(const x of s)a.push(x);return a;}
test('local HTTP JSON and streamed NDJSON with literal prompt',async()=>{
 let received='';await fixture((req,res)=>{if(req.url==='/api/tags'){res.setHeader('content-type','application/json');res.end('{"models":[]}');return;}req.on('data',b=>received+=b);req.on('end',()=>{res.setHeader('content-type','application/x-ndjson');res.write('{"text":"');res.end('é"}\n{"done":true}\n');});},async port=>{const h=createLocalHttpTransport({port,routes});assert.deepEqual(await h.json('tags',undefined,signal()),{models:[]});const prompt='hello; $(echo x)';assert.deepEqual(await collect(h.ndjson('chat',{prompt},signal())),[{text:'é'},{done:true}]);assert.deepEqual(JSON.parse(received),{prompt});});
});
test('route allowlist, request cap and redirects fail closed',async()=>{
 let hits=0;await fixture((_req,res)=>{hits++;res.writeHead(302,{location:'/other'});res.end();},async port=>{const h=createLocalHttpTransport({port,routes,maxRequestBytes:8});await assert.rejects(h.json('other',undefined,signal()));await assert.rejects(collect(h.ndjson('chat',{prompt:'too big'},signal())));assert.equal(hits,0);await assert.rejects(h.json('tags',undefined,signal()));assert.equal(hits,1);assert.throws(()=>createLocalHttpTransport({port,routes:[{...routes[0],path:'//example.com'}]}));});
});
test('HTTP status, content type, total response and frame limits',async()=>{
 let n=0;await fixture((_req,res)=>{n++;if(n===1){res.writeHead(503);res.end();return;}if(n===2){res.end('bad type');return;}res.setHeader('content-type','application/x-ndjson');res.end(n===3?'123456789\n':'1234\n1234\n1234\n');},async port=>{const h=createLocalHttpTransport({port,routes,maxResponseBytes:12,maxFrameBytes:8});await assert.rejects(h.json('tags',undefined,signal()),HttpStatusError);await assert.rejects(h.json('tags',undefined,signal()),/content type/);await assert.rejects(collect(h.ndjson('chat',{},signal())),/frame too large/);await assert.rejects(collect(h.ndjson('chat',{},signal())),/response limit/);});
});
test('HTTP abort and timeout do not retry and release capacity',async()=>{
 let hits=0;await fixture((_req,res)=>{hits++;if(hits===1)return;res.setHeader('content-type','application/json');res.end('{}');},async port=>{const h=createLocalHttpTransport({port,routes,timeoutMs:200,maxConcurrent:1});const c=new AbortController();c.abort();await assert.rejects(h.json('tags',undefined,c.signal));assert.equal(hits,0);await assert.rejects(h.json('tags',undefined,signal()));assert.equal(hits,1);assert.deepEqual(await h.json('tags',undefined,signal()),{});assert.equal(hits,2);});
});
