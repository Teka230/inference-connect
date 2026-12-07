import test from 'node:test';
import assert from 'node:assert/strict';
import {createCliActivator} from '../src/cli-activator.ts';
const config={id:'fixture',executable:process.execPath,args:['-e','process.stdin.pipe(process.stdout)'],cwd:process.cwd(),env:{},timeoutMs:3000,maxOutputBytes:1024,graceMs:100};
const signal=()=>new AbortController().signal;
test('literal prompt round trip without shell interpolation',async()=>{
 const p='hello; $(echo unsafe)\n{"x":1}';const r=await createCliActivator([config]).run('fixture',p,signal());
 assert.equal(r.status,'exited');assert.equal(r.exitCode,0);assert.equal(r.stdout,p);assert.equal(r.childClosed,true);
});
test('separate stderr and nonzero exit',async()=>{
 const r=await createCliActivator([{...config,args:['-e','process.stdin.resume(); process.stdin.on("end",()=>{console.error("error");process.exitCode=7})']}]).run('fixture','x',signal());
 assert.equal(r.exitCode,7);assert.equal(r.stderr,'error\n');assert.equal(r.status,'exited');
});
test('output budget and timeout bound local process',async()=>{
 const a=await createCliActivator([{...config,args:['-e','process.stdin.resume();setInterval(()=>console.log("x".repeat(2000)),10)']}]).run('fixture','x',signal());
 assert.equal(a.status,'output_limit');assert.equal(a.capturedBytes,1024);assert.equal(a.childClosed,true);
 const b=await createCliActivator([{...config,args:['-e','setInterval(()=>{},1000)'],timeoutMs:100}]).run('fixture','x',signal());assert.equal(b.status,'timeout');assert.equal(b.childClosed,true);
});
test('abort, concurrent and unknown invocation',async()=>{
 const a=createCliActivator([{...config,args:['-e','setInterval(()=>{},1000)']}]);const c=new AbortController();const r=a.run('fixture','x',c.signal);
 await assert.rejects(a.run('fixture','x',signal()));c.abort();assert.equal((await r).status,'aborted');await assert.rejects(a.run('fixture','x',c.signal));await assert.rejects(a.run('other','x',signal()));
});
test('missing executable and relative executable',async()=>{
 const r=await createCliActivator([{...config,executable:config.executable+'-missing'}]).run('fixture','x',signal());assert.equal(r.status,'spawn_failed');assert.equal(r.childClosed,true);
 assert.throws(()=>createCliActivator([{...config,executable:'node'}]));
});
