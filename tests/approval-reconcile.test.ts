import test from 'node:test';
import assert from 'node:assert/strict';
import {createExecutionManager} from '../src/execution-manager.ts';
import {initial,reduce} from '../src/lifecycle.ts';
import {createConnectorRegistry} from '../src/sdk.ts';
import {parseEvent} from '../src/validation.ts';
import type {Activation,Approval,Event,Invocation,UsagePolicy} from '../src/contracts.ts';
import type {Connector} from '../src/sdk.ts';
const use={trigger:'user',execution:'interactive',authentication:'none',billing:'local',integration:'personal',distribution:'private',purpose:'model-inference'} as const;
const policy:UsagePolicy={schemaVersion:'usage-policy/v1',id:'p',bindingFingerprint:'fixture',context:use,decision:'allowed',source:'https://example.invalid/policy',reviewedAt:'2020-01-01T00:00:00.000Z',expiresAt:'2099-01-01T00:00:00.000Z',conditions:[]};
const activation:Activation={schemaVersion:'activation/v1',id:'a',connectorId:'fixture',kind:'attach',transport:'fixture',protocol:'fixture',ownership:'borrowed',lifecycle:'one-shot'};
const request:Invocation={schemaVersion:'invocation/v1',id:'r',binding:{schemaVersion:'execution-binding/v1',id:'b',consumerRef:'test',connectorId:'fixture',activationId:'a',engineId:'fixture',modelId:null,accountRef:null,profileRef:'local',workspaceRef:null,sessionRef:null,fingerprint:'fixture'},prompt:'hello',contextRefs:[],requiredCapabilities:[],use};
const signal=()=>new AbortController().signal;
const doneResult={servedModel:'fixture',finishReason:'stop',usage:{},reasoningTraceObserved:false};
function approval(id:string,executionId='r',expiresAt=new Date(Date.now()+300000).toISOString()):Approval{
 return {schemaVersion:'approval/v1',id,executionId,nativeRequestRef:'native-'+id,description:'Write the file',expiresAt,options:['approve','reject']};
}
function stamp(id:string,seq:number,extra:Record<string,unknown>):Event{
 return {schemaVersion:'execution-event/v1',executionId:id,seq,at:new Date().toISOString(),...extra} as Event;
}
function fixture(){
 const descriptor={schemaVersion:'connector/v1',id:'fixture',version:'1',ports:['discovery','activation','invocation','events','approval','control']} as const;
 const queue:((id:string,seq:number)=>Event)[]=[];
 const observed:number[]=[];
 let crash=false,failDecide=false,acceptId='a1';
 let reconcileWith:(id:string,after:number)=>Event=()=>{throw Error('unexpected reconcile');};
 const terminal=new Set(['approval_required','completed','failed','cancelled','disconnected']);
 const connector:Connector={descriptor,ports:{
  discovery:{async inspect(){return {descriptor,capabilityIds:[]};}},
  activation:{async activate(){return {connectionRef:'c'};},async release(){}},
  invocation:{async start(input){return {executionId:input.id,nativeTurnRef:null};}},
  events:{async *events(id,after,streamSignal){
   observed.push(after);
   if(streamSignal.aborted)throw Error('aborted');
   if(crash)throw Error('stream lost');
   let seq=after;
   while(queue.length){
    const event=queue.shift()!(id,++seq);
    yield event;
    if(terminal.has(event.kind))return;
   }
  }},
  approval:{async decide(_id,approvalId,decision,decideSignal){if(failDecide||decideSignal.aborted||approvalId!==acceptId)throw Error('lost decision');void decision;}},
  control:{async interrupt(_id,interruptSignal){if(interruptSignal.aborted)throw Error('aborted');},async reconcile(id,after,reconcileSignal){observed.push(after);if(reconcileSignal.aborted)throw Error('aborted');return reconcileWith(id,after);}}
 }};
 return {connector,observed,queue,crash(value=true){crash=value;},failDecisions(){failDecide=true;},accept(id:string){acceptId=id;},reconcile(fn:(id:string,after:number)=>Event){reconcileWith=fn;}};
}
function manager(connector:Connector){
 const registry=createConnectorRegistry();registry.register(connector);return createExecutionManager(registry,async()=>policy);
}
async function pull(m:ReturnType<typeof manager>,id=request.id){
 const seen:Event[]=[];for await(const event of m.stream(id,signal()))seen.push(event);return seen;
}
test('decision acknowledgment waits for the adapter event',async()=>{
 const fx=fixture();const m=manager(fx.connector);
 assert.equal((await m.start(request,activation,signal())).approval,undefined);
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'approval_required',approval:approval('a1')}));
 const first=await pull(m);
 assert.deepEqual(first.map(event=>event.kind),['approval_required']);
 const waiting=m.status('r');
 assert.equal(waiting.state,'awaiting_approval');assert.equal(waiting.approval?.id,'a1');assert.equal(waiting.lastSequence,3);
 await m.decide('r','a1','approve',signal());
 const acked=m.status('r');
 assert.equal(acked.state,'awaiting_approval');assert.equal(acked.lastSequence,3);
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'approval_decided',approvalId:'a1',decision:'approve'}));
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'text_delta',text:'go'}));
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'completed',result:doneResult}));
 const second=await pull(m);
 assert.deepEqual(second.map(event=>event.kind),['approval_decided','text_delta','completed']);
 const done=m.status('r');
 assert.equal(done.state,'completed');assert.equal(done.approval,undefined);assert.equal(done.servedModel,'fixture');
 const other:Invocation={...request,id:'r2'};
 await m.start(other,activation,signal());
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'approval_required',approval:approval('a1','r2')}));
 await pull(m,'r2');
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'text_delta',text:'early'}));
 const skipped=await pull(m,'r2');
 assert.deepEqual(skipped.map(event=>event.kind),['disconnected']);
 assert.equal(m.status('r2').state,'disconnected');assert.equal(m.status('r2').approval?.id,'a1');
});
test('interrupt acknowledgment waits for cancellation',async()=>{
 const fx=fixture();const m=manager(fx.connector);
 await m.start(request,activation,signal());
 await m.interrupt('r',signal());
 assert.equal(m.status('r').state,'running');assert.equal(m.status('r').lastSequence,2);
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'cancel_requested'}));
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'cancelled'}));
 assert.deepEqual((await pull(m)).map(event=>event.kind),['cancel_requested','cancelled']);
 assert.equal(m.status('r').state,'cancelled');
 await m.release('r');
 const lost=fixture();lost.connector.ports.control!.interrupt=async()=>{throw Error('lost interrupt');};
 const broken=manager(lost.connector);
 await broken.start(request,activation,signal());
 await broken.interrupt('r',signal());
 assert.equal(broken.status('r').state,'disconnected');assert.equal(broken.status('r').lastSequence,3);
 lost.reconcile((id,after)=>stamp(id,after+1,{kind:'reconciled',remoteState:'cancelled'}));
 assert.equal((await broken.reconcile('r',signal())).state,'cancelled');
 await broken.release('r');
});
test('reconciliation requires the last sequence and a fresh approval snapshot',async()=>{
 const fx=fixture();const m=manager(fx.connector);
 await m.start(request,activation,signal());
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'text_delta',text:'partial'}));
 assert.deepEqual((await pull(m)).map(event=>event.kind),['text_delta','disconnected']);
 assert.equal(m.status('r').lastSequence,4);assert.equal(m.status('r').approval,undefined);
 const snap=approval('snap');
 fx.reconcile((id,after)=>stamp(id,after+1,{kind:'reconciled',remoteState:'awaiting_approval'}));
 await assert.rejects(m.reconcile('r',signal()),/invalid event/);
 fx.reconcile((id,after)=>stamp(id,after+2,{kind:'reconciled',remoteState:'running'}));
 await assert.rejects(m.reconcile('r',signal()),/expected reconciliation/);
 fx.reconcile((id,after)=>stamp(id,after+1,{kind:'reconciled',remoteState:'awaiting_approval',approval:approval('snap','other')}));
 await assert.rejects(m.reconcile('r',signal()),/approval snapshot required/);
 fx.reconcile((id,after)=>stamp(id,after+1,{kind:'reconciled',remoteState:'awaiting_approval',approval:approval('snap','r','2020-01-01T00:00:00.000Z')}));
 await assert.rejects(m.reconcile('r',signal()),/approval snapshot required/);
 fx.reconcile((id,after)=>stamp(id,after+1,{kind:'reconciled',remoteState:'completed',approval:snap}));
 await assert.rejects(m.reconcile('r',signal()),/invalid event/);
 assert.equal(m.status('r').state,'disconnected');assert.equal(m.status('r').lastSequence,4);
 assert.deepEqual(fx.observed.filter((_value,index)=>index>0),[4,4,4,4,4]);
 fx.reconcile((id,after)=>stamp(id,after+1,{kind:'reconciled',remoteState:'awaiting_approval',approval:snap}));
 const recovered=await m.reconcile('r',signal());
 snap.description='changed';
 assert.equal(recovered.state,'awaiting_approval');assert.equal(recovered.approval?.id,'snap');assert.equal(recovered.approval?.description,'Write the file');assert.equal(recovered.approval?.nativeRequestRef,'native-snap');assert.equal(recovered.lastSequence,5);
 await assert.rejects(m.decide('r','a1','approve',signal()),/invalid approval decision/);
 assert.equal(m.status('r').state,'awaiting_approval');
 fx.accept('snap');
 await m.decide('r','snap','reject',signal());
 assert.equal(m.status('r').state,'awaiting_approval');
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'approval_decided',approvalId:'snap',decision:'reject'}));
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'cancelled'}));
 assert.deepEqual((await pull(m)).map(event=>event.kind),['approval_decided','cancelled']);
 assert.equal(m.status('r').state,'cancelled');assert.equal(m.status('r').approval,undefined);
 await assert.rejects(m.reconcile('r',signal()),/not reconcilable/);
 await m.release('r');
});
test('failed decision keeps the approval until a native observation',async()=>{
 const fx=fixture();fx.failDecisions();const m=manager(fx.connector);
 await m.start(request,activation,signal());
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'approval_required',approval:approval('a1')}));
 await pull(m);
 await m.decide('r','a1','approve',signal());
 const lost=m.status('r');
 assert.equal(lost.state,'disconnected');assert.equal(lost.approval?.id,'a1');assert.equal(lost.lastSequence,4);
 fx.reconcile((id,after)=>stamp(id,after+1,{kind:'reconciled',remoteState:'running'}));
 const running=await m.reconcile('r',signal());
 assert.equal(running.state,'running');assert.equal(running.approval,undefined);
 await assert.rejects(m.decide('r','a1','approve',signal()),/invalid approval decision/);
 assert.deepEqual((await pull(m)).map(event=>event.kind),['disconnected']);
 fx.reconcile((id,after)=>stamp(id,after+1,{kind:'reconciled',remoteState:'cancelled'}));
 assert.equal((await m.reconcile('r',signal())).state,'cancelled');
 await m.release('r');
});
test('control calls wait until the stream releases the execution',async()=>{
 const fx=fixture();const m=manager(fx.connector);
 await m.start(request,activation,signal());
 fx.queue.push((id,seq)=>stamp(id,seq,{kind:'text_delta',text:'partial'}));
 const iter=m.stream('r',signal())[Symbol.asyncIterator]();
 const first=await iter.next();
 assert.equal(first.value?.kind,'text_delta');
 await assert.rejects(m.decide('r','a1','approve',signal()),/execution busy/);
 await assert.rejects(m.interrupt('r',signal()),/execution busy/);
 const second=await iter.next();
 assert.equal(second.value?.kind,'disconnected');
 assert.equal((await iter.next()).done,true);
 assert.equal(m.status('r').state,'disconnected');
});
test('reducer replaces a stored approval only from a fresh snapshot',()=>{
 const at='2026-12-02T10:00:00.000Z';
 const ev=(seq:number,kind:Event['kind'],extra:Record<string,unknown>={}):Event=>({schemaVersion:'execution-event/v1',executionId:'run-1',seq,at,kind,...extra} as Event);
 const stored:Approval={schemaVersion:'approval/v1',id:'a1',executionId:'run-1',nativeRequestRef:'native-a',description:'Write the file',expiresAt:'2026-12-02T10:01:00.000Z',options:['approve','reject']};
 let state=reduce(reduce(initial('run-1'),ev(1,'authorizing')),ev(2,'started'));
 state=reduce(state,ev(3,'approval_required',{approval:stored}));
 state=reduce(state,ev(4,'disconnected'));
 const snap:Approval={...stored,id:'snap',expiresAt:'2026-12-02T10:05:00.000Z'};
 const replaced=reduce(state,ev(5,'reconciled',{remoteState:'awaiting_approval',approval:snap}));
 assert.equal(replaced.state,'awaiting_approval');assert.equal(replaced.approval?.id,'snap');
 assert.throws(()=>reduce(state,ev(5,'reconciled',{remoteState:'awaiting_approval'})),/approval snapshot required/);
 assert.throws(()=>reduce(state,ev(5,'reconciled',{remoteState:'awaiting_approval',approval:{...snap,executionId:'other'}})),/approval snapshot required/);
 assert.throws(()=>reduce(state,ev(5,'reconciled',{remoteState:'awaiting_approval',approval:{...snap,expiresAt:at}})),/approval snapshot required/);
 assert.throws(()=>reduce(state,ev(5,'reconciled',{remoteState:'completed',approval:snap})),/unexpected approval snapshot/);
 const base={schemaVersion:'execution-event/v1',executionId:'run-1',seq:5,at};
 assert.throws(()=>parseEvent({...base,kind:'reconciled',remoteState:'awaiting_approval'}));
 assert.throws(()=>parseEvent({...base,kind:'reconciled',remoteState:'completed',approval:snap}));
 const parsed=parseEvent({...base,kind:'reconciled',remoteState:'awaiting_approval',approval:snap});
 assert.equal(parsed.kind,'reconciled');if(parsed.kind==='reconciled'&&parsed.remoteState==='awaiting_approval'){parsed.approval.description='mutated';assert.equal(snap.description,'Write the file');}
});
