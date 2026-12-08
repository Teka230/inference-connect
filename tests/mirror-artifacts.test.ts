import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createExecutionManager} from '../src/execution-manager.ts';
import {createConversationMirror} from '../src/mirror.ts';
import {MAX_ARTIFACT_BYTES,collectWorkspaceArtifact,verifyArtifactBytes} from '../src/artifacts.ts';
import {parseArtifact,parseEvent} from '../src/validation.ts';
import {initial,reduce} from '../src/lifecycle.ts';
import type {Activation,Artifact,Event,Invocation,UsagePolicy} from '../src/contracts.ts';
import type {Connector} from '../src/sdk.ts';
const at='2026-12-08T12:00:00.000Z';
const use={trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'} as const;
const request:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'fixture',activationId:'a',engineId:'fixture',modelId:null,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'hello',contextRefs:[],requiredCapabilities:[],use};
const activation:Activation={schemaVersion:'activation/v1',id:'a',connectorId:'fixture',kind:'attach',transport:'fixture',protocol:'fixture',ownership:'borrowed',lifecycle:'one-shot'};
const policy:UsagePolicy={schemaVersion:'usage-policy/v1',id:'p',bindingFingerprint:'fixture',context:use,decision:'allowed',source:'https://example.invalid/policy',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]};
const signal=()=>new AbortController().signal;
type Message={id:string;role:'user'|'assistant'|'tool'|'system';text:string};
function conversation(revision:string|null,messages:Message[],completeness:'complete'|'partial'|'unknown'='partial'){
 return {schemaVersion:'conversation/v1' as const,bindingId:'b',externalSessionId:'s',revision,observedAt:at,completeness,messages};
}
function digest(body:Uint8Array){return createHash('sha256').update(body).digest('hex');}
function artifactOf(id:string,body:Uint8Array,attribution:'verified'|'unverified'='unverified'):Artifact{
 return {schemaVersion:'artifact/v1',id,executionId:'r',nativeTurnRef:null,mediaType:'text/plain',bytes:body.length,sha256:digest(body),origin:'response',attribution,contentRef:id};
}
type Step={kind:'artifact';artifact:Artifact;body:Uint8Array}|{kind:'completed'}|{kind:'bad';artifact:Artifact};
function harness(steps:Step[],hooks?:{port?:boolean;list?:(items:Artifact[])=>Artifact[];fetch?:(ref:string,body:Uint8Array)=>Uint8Array}){
 const bodies=new Map<string,Uint8Array>();const metas:Artifact[]=[];let fetches=0;
 const descriptor={schemaVersion:'connector/v1' as const,id:'fixture',version:'1',ports:['discovery','activation','invocation','events'] as const};
 const ports:Connector['ports']={
  discovery:{async inspect(){return {descriptor,capabilityIds:[]};}},
  activation:{async activate(){return {connectionRef:'c'};},async release(){}},
  invocation:{async start(){return {executionId:'r',nativeTurnRef:null};}},
  events:{async *events(id,after){
   let seq=after;
   for(const step of steps){
    seq+=1;
    if(step.kind==='completed'){const event:Event={schemaVersion:'execution-event/v1',executionId:id,seq,at,kind:'completed'};yield event;continue;}
    const artifact={...step.artifact,executionId:id};
    if(step.kind==='artifact'){bodies.set(artifact.id,step.body);metas.push(artifact);}
    const event:Event={schemaVersion:'execution-event/v1',executionId:id,seq,at,kind:'artifact',artifact};yield event;
   }
  }}
 };
 if(hooks?.port!==false)ports.artifact={
  async list(){const items=metas.map(item=>structuredClone(item));return hooks?.list?hooks.list(items):items;},
  async fetch(ref){fetches+=1;const body=bodies.get(ref);if(!body)throw Error('missing');return hooks?.fetch?hooks.fetch(ref,body):body;}
 };
 return {m:createExecutionManager({get:()=>({descriptor,ports})},async()=>policy),fetches:()=>fetches};
}
test('mirror records observations without merging or inventing history',()=>{
 const mirror=createConversationMirror();
 const first=conversation(null,[{id:'m1',role:'user',text:'hello'}]);
 const saved=mirror.observe(first);
 saved.messages[0]!.text='changed';first.messages[0]!.text='mutated-input';
 assert.equal(mirror.read('b','s').messages[0]?.text,'hello');
 assert.throws(()=>mirror.read('b','missing'),/mirror miss/);
 const repeat=conversation(null,[{id:'m1',role:'user',text:'hello'}]);
 repeat.observedAt='2026-12-08T13:00:00.000Z';
 assert.equal(mirror.observe(repeat).observedAt,at);
 assert.throws(()=>mirror.observe(conversation(null,[{id:'m1',role:'user',text:'other'}])),/mirror conflict/);
 assert.throws(()=>mirror.observe({...conversation(null,[{id:'m1',role:'user',text:'hello'}]),completeness:'complete'}),/mirror conflict/);
 mirror.observe(conversation('rev-1',[{id:'m1',role:'user',text:'hello'}]));
 assert.throws(()=>mirror.observe(conversation(null,[{id:'m1',role:'user',text:'hello'}])),/mirror revision missing/);
 assert.throws(()=>mirror.observe(conversation('rev-1',[{id:'m1',role:'user',text:'changed'}])),/mirror conflict/);
 assert.deepEqual(mirror.observe(conversation('rev-2',[{id:'m2',role:'assistant',text:'only-new'}])).messages.map(message=>message.id),['m2']);
 assert.equal(mirror.observe(conversation('rev-3',[{id:'m3',role:'tool',text:'trace'}])).messages[0]?.role,'tool');
 assert.throws(()=>mirror.observe(conversation('rev-4',[{id:'m4',role:'user',text:'x'},{id:'m4',role:'assistant',text:'y'}])),/invalid conversation/);
 assert.throws(()=>mirror.observe(conversation('rev-4',[{id:'m5',role:'narrator' as 'user',text:'x'}])),/invalid conversation/);
 const chunk='a'.repeat(60000);
 assert.throws(()=>mirror.observe(conversation('rev-4',[1,2,3,4,5].map(n=>({id:'b'+n,role:'user' as const,text:chunk})))),/invalid conversation/);
 assert.deepEqual(mirror.read('b','s').messages.map(message=>message.id),['m3']);
 assert.throws(()=>mirror.read('other','s'),/mirror miss/);
 assert.throws(()=>mirror.observe([]),/invalid conversation/);
});
test('workspace collection verifies bytes inside a real directory',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ic7-'));
 try{
  const root=join(dir,'root');const outside=join(dir,'secret.txt');const outsideDir=join(dir,'outside');
  mkdirSync(root);mkdirSync(join(root,'nested'));mkdirSync(outsideDir);
  writeFileSync(join(root,'nested','inner.txt'),'inner');
  writeFileSync(join(root,'note.txt'),'hello');
  writeFileSync(join(root,'empty.txt'),'');
  writeFileSync(join(root,'full.bin'),Buffer.alloc(MAX_ARTIFACT_BYTES,1));
  writeFileSync(join(root,'big.bin'),Buffer.alloc(MAX_ARTIFACT_BYTES+1,1));
  writeFileSync(outside,'do-not-read-secret-bytes');
  writeFileSync(join(outsideDir,'hidden.txt'),'do-not-read-hidden-bytes');
  symlinkSync(outside,join(root,'escape'));
  symlinkSync(join(root,'note.txt'),join(root,'alias'));
  symlinkSync(outsideDir,join(root,'via'));
  symlinkSync(root,join(dir,'root-link'));
  const note=await collectWorkspaceArtifact({root,relativePath:'note.txt',executionId:'run-1',id:'note',mediaType:'text/plain'});
  assert.equal(note.artifact.attribution,'verified');
  assert.equal(note.artifact.origin,'workspace');
  assert.equal(note.artifact.contentRef,'note.txt');
  assert.equal(note.artifact.sha256,digest(Buffer.from('hello')));
  assert.equal(Buffer.from(note.bytes).toString(),'hello');
  assert.equal((await collectWorkspaceArtifact({root,relativePath:'nested/inner.txt',executionId:'run-1',id:'inner',mediaType:'text/plain'})).artifact.contentRef,'nested/inner.txt');
  assert.equal((await collectWorkspaceArtifact({root,relativePath:'empty.txt',executionId:'run-1',id:'empty',mediaType:'text/plain'})).artifact.sha256,'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  const full=await collectWorkspaceArtifact({root,relativePath:'full.bin',executionId:'run-1',id:'full',mediaType:'application/octet-stream'});
  assert.equal(full.artifact.bytes,MAX_ARTIFACT_BYTES);
  assert.equal(full.bytes.length,MAX_ARTIFACT_BYTES);
  const rejected=['../secret.txt','nested/../../secret.txt','/etc/passwd','nested/../note.txt','alias','escape','via/hidden.txt','foo\\bar'];
  for(const relativePath of rejected){
   await assert.rejects(collectWorkspaceArtifact({root,relativePath,executionId:'run-1',id:'x',mediaType:'text/plain'}),(error:Error)=>{
    assert.match(error.message,/^artifact /);
    assert.equal(error.message.includes('do-not-read'),false);
    assert.equal(error.message.includes(outside),false);
    return true;
   });
  }
  await assert.rejects(collectWorkspaceArtifact({root:join(dir,'root-link'),relativePath:'note.txt',executionId:'run-1',id:'x',mediaType:'text/plain'}),/artifact root rejected/);
  await assert.rejects(collectWorkspaceArtifact({root,relativePath:'big.bin',executionId:'run-1',id:'big',mediaType:'application/octet-stream'}),/artifact too large/);
  await assert.rejects(collectWorkspaceArtifact({root,relativePath:'missing.txt',executionId:'run-1',id:'m',mediaType:'text/plain'}),/artifact file rejected/);
  await assert.rejects(collectWorkspaceArtifact({root,relativePath:'nested',executionId:'run-1',id:'d',mediaType:'text/plain'}),/artifact file rejected/);
  const aborted=new AbortController();aborted.abort();
  await assert.rejects(collectWorkspaceArtifact({root,relativePath:'note.txt',executionId:'run-1',id:'note',mediaType:'text/plain',signal:aborted.signal}),/artifact read aborted/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('manager keeps unverified artifact metadata and verifies fetched bytes',async()=>{
 const hello=new Uint8Array(Buffer.from('hello'));const log=new Uint8Array(Buffer.from('log'));
 let bad=false;let mode:'ok'|'swap'|'extra'='ok';
 const opened=harness([
  {kind:'artifact',artifact:artifactOf('img',hello),body:hello},
  {kind:'artifact',artifact:artifactOf('log',log),body:log},
  {kind:'completed'}
 ],{list:items=>mode==='swap'?[items[1]!,items[0]!]:mode==='extra'?[...items,structuredClone(items[0]!)]:items,fetch:(_ref,body)=>bad?new Uint8Array([1]):body});
 const {m}=opened;
 assert.equal((await m.start(request,activation,signal())).state,'running');
 const iter=m.stream('r',signal())[Symbol.asyncIterator]();
 assert.equal((await iter.next()).value.kind,'artifact');
 await assert.rejects(m.fetchArtifact('r','img',signal()),/execution busy/);
 await assert.rejects(m.listArtifacts('r',signal()),/execution busy/);
 assert.equal(opened.fetches(),0);
 assert.equal((await iter.next()).value.kind,'artifact');
 assert.equal((await iter.next()).value.kind,'completed');
 assert.equal((await iter.next()).done,true);
 assert.deepEqual(m.status('r').artifactRefs,['img','log']);
 await assert.rejects(m.fetchArtifact('r','missing',signal()),/unknown artifact/);
 assert.equal(opened.fetches(),0);
 const listed=await m.listArtifacts('r',signal());
 assert.deepEqual(listed.map(item=>item.id),['img','log']);
 assert.equal(listed[0]?.attribution,'unverified');
 listed[0]!.mediaType='changed';
 assert.equal((await m.listArtifacts('r',signal()))[0]?.mediaType,'text/plain');
 const fetched=await m.fetchArtifact('r','img',signal());
 assert.equal(fetched.artifact.attribution,'verified');
 assert.equal(fetched.artifact.sha256,digest(hello));
 assert.equal(m.status('r').artifactRefs.includes('img'),true);
 fetched.bytes[0]=0;
 assert.equal((await m.fetchArtifact('r','img',signal())).bytes[0],hello[0]);
 bad=true;
 await assert.rejects(m.fetchArtifact('r','img',signal()),/artifact bytes mismatch/);
 assert.equal((await m.listArtifacts('r',signal()))[0]?.attribution,'unverified');
 assert.deepEqual(m.status('r').artifactRefs,['img','log']);
 mode='swap';
 await assert.rejects(m.listArtifacts('r',signal()),/artifact list mismatch/);
 mode='extra';
 await assert.rejects(m.listArtifacts('r',signal()),/artifact list mismatch/);
 const direct=verifyArtifactBytes(artifactOf('img',hello),hello);
 assert.equal(direct.attribution,'verified');
 assert.throws(()=>verifyArtifactBytes(direct,hello),/artifact attribution mismatch/);
 assert.throws(()=>verifyArtifactBytes(artifactOf('img',hello),new Uint8Array([1])),/artifact bytes mismatch/);
});
test('artifact events cannot assert verification or exceed the byte cap',async()=>{
 const hello=new Uint8Array(Buffer.from('hello'));
 const verified=artifactOf('img',hello,'verified');
 const huge={...artifactOf('img',hello),bytes:MAX_ARTIFACT_BYTES+1};
 const base={schemaVersion:'execution-event/v1' as const,executionId:'r',seq:3,at,kind:'artifact' as const};
 assert.throws(()=>parseEvent({...base,artifact:verified}),/invalid event/);
 assert.throws(()=>parseEvent({...base,artifact:huge}),/invalid event/);
 assert.equal(parseArtifact(verified).attribution,'verified');
 let running=reduce(initial('r'),{schemaVersion:'execution-event/v1',executionId:'r',seq:1,at,kind:'authorizing'});
 running=reduce(running,{schemaVersion:'execution-event/v1',executionId:'r',seq:2,at,kind:'started'});
 assert.throws(()=>reduce(running,{...base,artifact:verified}),/invalid artifact/);
 assert.throws(()=>reduce(running,{...base,artifact:huge}),/invalid artifact/);
 const duplicate=harness([{kind:'artifact',artifact:artifactOf('img',hello),body:hello},{kind:'artifact',artifact:artifactOf('img',hello),body:hello}]);
 await duplicate.m.start(request,activation,signal());
 const seen:string[]=[];
 for await(const event of duplicate.m.stream('r',signal()))seen.push(event.kind);
 assert.deepEqual(seen,['artifact','disconnected']);
 assert.deepEqual(duplicate.m.status('r').artifactRefs,['img']);
 const claimed=harness([{kind:'bad',artifact:verified}]);
 await claimed.m.start(request,activation,signal());
 const claimedSeen:string[]=[];
 for await(const event of claimed.m.stream('r',signal()))claimedSeen.push(event.kind);
 assert.deepEqual(claimedSeen,['disconnected']);
 assert.deepEqual(claimed.m.status('r').artifactRefs,[]);
 const many:Step[]=[];
 for(let i=0;i<33;i++)many.push({kind:'artifact',artifact:artifactOf('a'+i,hello),body:hello});
 const limited=harness(many);
 await limited.m.start(request,activation,signal());
 await limited.m.pump('r',signal());
 assert.equal(limited.m.status('r').state,'disconnected');
 assert.equal(limited.m.status('r').artifactRefs.length,32);
 assert.equal(limited.m.status('r').artifactRefs.includes('a32'),false);
 const bare=harness([{kind:'artifact',artifact:artifactOf('img',hello),body:hello},{kind:'completed'}],{port:false});
 await bare.m.start(request,activation,signal());
 await bare.m.pump('r',signal());
 await assert.rejects(bare.m.fetchArtifact('r','missing',signal()),/unknown artifact/);
 await assert.rejects(bare.m.fetchArtifact('r','img',signal()),/artifact port unavailable/);
 await assert.rejects(bare.m.listArtifacts('r',signal()),/artifact port unavailable/);
});
