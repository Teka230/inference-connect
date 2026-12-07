import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {spawn} from 'node:child_process';
import {readJsonLines} from '../src/jsonl.ts';
import {createJsonRpc,RpcRemoteError} from '../src/jsonrpc.ts';
const signal=()=>new AbortController().signal;
async function collect(xs:AsyncIterable<unknown>){const out:unknown[]=[];for await(const x of xs)out.push(x);return out;}
async function* bytes(...chunks:Buffer[]){yield*chunks;}
test('JSONL handles split Unicode, CRLF and final line',async()=>{
 const b=Buffer.from('{"text":"é"}\r\n{"n":2}');const chunks=[...b].map(x=>Buffer.from([x]));assert.deepEqual(await collect(readJsonLines(bytes(...chunks))),[{text:'é'},{n:2}]);
});
test('JSONL rejects oversized, malformed and invalid UTF-8 frames',async()=>{
 for(const b of [Buffer.from('12345'),Buffer.from('no\n'),Buffer.from([34,255,34,10])])await assert.rejects(collect(readJsonLines(bytes(b),4)));
});
test('RPC out-of-order replies and notification',async()=>{
 const i=new PassThrough(),o=new PassThrough();let note:unknown;const rpc=createJsonRpc(i,o,{onNotification:(_m,p)=>{note=p;}});
 try{const a=rpc.request('a',{},signal()),b=rpc.request('b',{},signal());i.write('{"jsonrpc":"2.0","id":"2","result":2}\n{"jsonrpc":"2.0","method":"progress","params":{"value":5}}\n{"jsonrpc":"2.0","id":"1","result":1}\n');assert.deepEqual(await Promise.all([a,b]),[1,2]);assert.deepEqual(note,{value:5});}finally{rpc.close();}
});
test('RPC inbound request uses explicit handler while outbound request is pending',async()=>{
 const i=new PassThrough(),o=new PassThrough();const rpc=createJsonRpc(i,o,{onRequest:(m,p)=>({m,p})});
 try{const frames=readJsonLines(o);const result=rpc.request('turn/start',{},signal());await frames.next();i.write('{"jsonrpc":"2.0","id":7,"method":"approval","params":{"file":"x"}}\n');assert.deepEqual((await frames.next()).value,{jsonrpc:'2.0',id:7,result:{m:'approval',p:{file:'x'}}});i.write('{"jsonrpc":"2.0","id":"1","result":"ok"}\n');assert.equal(await result,'ok');}finally{rpc.close();}
});
test('RPC rejects unhandled requests, remote errors, abort and timeout',async()=>{
 const i=new PassThrough(),o=new PassThrough();const rpc=createJsonRpc(i,o,{timeoutMs:100});
 try{const frames=readJsonLines(o);i.write('{"jsonrpc":"2.0","id":9,"method":"approval"}\n');assert.equal(((await frames.next()).value as any).error.code,-32601);
 const a=rpc.request('a',{},signal());i.write('{"jsonrpc":"2.0","id":"1","error":{"code":-1,"message":"private"}}\n');await assert.rejects(a,RpcRemoteError);
 const c=new AbortController();const b=rpc.request('b',{},c.signal);c.abort();await assert.rejects(b,/aborted/);await assert.rejects(rpc.request('c',{},signal()),/timeout/);
 }finally{rpc.close();}
});
test('RPC malformed frame and EOF fail pending calls without retry',async()=>{
 for(const payload of ['bad\n','']){const i=new PassThrough(),o=new PassThrough();const rpc=createJsonRpc(i,o);const r=rpc.request('x',{},signal());i.end(payload);await assert.rejects(r,/closed/);assert.equal(rpc.closed,true);}
});
test('RPC runs over real local child stdio',async()=>{
 const code='const rl=require("node:readline").createInterface({input:process.stdin});rl.on("line",s=>{const x=JSON.parse(s);console.log(JSON.stringify({jsonrpc:"2.0",id:x.id,result:x.params}))})';
 const c=spawn(process.execPath,['-e',code],{stdio:['pipe','pipe','pipe'],env:{}});const rpc=createJsonRpc(c.stdout,c.stdin,{timeoutMs:3000});
 try{assert.deepEqual(await rpc.request('echo',{hello:'world'},signal()),{hello:'world'});}finally{const closed=new Promise<void>(r=>c.once('close',()=>r()));rpc.close();c.kill();await closed;}
});
