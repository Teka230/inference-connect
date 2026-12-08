import type { Approval, Event, State } from './contracts.ts';
export interface ExecutionState { executionId:string; state:State; seq:number; approval:Approval|null; beforeDisconnect:State|null }
export function initial(executionId:string):ExecutionState {return {executionId,state:'created',seq:0,approval:null,beforeDisconnect:null};}
const terminal=(s:State)=>['completed','failed','cancelled'].includes(s);
/** Apply only acknowledged events; a local cancellation request is not remote cancellation. */
export function reduce(current:ExecutionState,event:Event):ExecutionState {
 if(event.schemaVersion!=='execution-event/v1'||event.executionId!==current.executionId||!Number.isSafeInteger(event.seq)||event.seq!==current.seq+1||!Number.isFinite(Date.parse(event.at))||terminal(current.state))throw Error('invalid event');
 const next=structuredClone(current);next.seq=event.seq;
 const requireState=(...states:State[])=>{if(!states.includes(current.state))throw Error('invalid transition');};
 switch(event.kind){
 case 'authorizing':requireState('created');next.state='authorizing';break;
 case 'started':requireState('authorizing');next.state='running';break;
 case 'approval_required':requireState('running');if(event.approval.executionId!==current.executionId||!event.approval.id||Date.parse(event.approval.expiresAt)<=Date.parse(event.at)||!Number.isFinite(Date.parse(event.approval.expiresAt)))throw Error('invalid approval');next.approval=structuredClone(event.approval);next.state='awaiting_approval';break;
 case 'approval_decided':requireState('awaiting_approval');if(!current.approval||event.approvalId!==current.approval.id||!current.approval.options.includes(event.decision)||Date.parse(event.at)>=Date.parse(current.approval.expiresAt))throw Error('invalid decision');next.approval=null;next.state='running';break;
 case 'cancel_requested':requireState('running','awaiting_approval');next.state='cancelling';next.approval=null;break;
 case 'disconnected':requireState('authorizing','running','awaiting_approval','cancelling');next.beforeDisconnect=current.state;next.state='disconnected';break;
 case 'reconciled':{
  requireState('disconnected');
  if(!['running','awaiting_approval','cancelling','completed','failed','cancelled'].includes(event.remoteState))throw Error('invalid remote state');
  if(event.remoteState==='awaiting_approval'){
   const snap=event.approval;
   if(!snap||snap.executionId!==current.executionId||!snap.id||Date.parse(snap.expiresAt)<=Date.parse(event.at)||!Number.isFinite(Date.parse(snap.expiresAt)))throw Error('approval snapshot required');
   next.approval=structuredClone(snap);
  }else{
   if('approval' in event)throw Error('unexpected approval snapshot');
   next.approval=null;
  }
  next.state=event.remoteState;next.beforeDisconnect=null;break;
 }
 case 'completed':case 'failed':case 'cancelled':requireState('authorizing','running','awaiting_approval','cancelling');if(event.kind==='completed'&&current.state==='authorizing')throw Error('not started');next.state=event.kind;next.approval=null;break;
 case 'reasoning_delta':case 'text_delta':requireState('running','cancelling');break;
 case 'tool_calls':requireState('running','cancelling');if(event.calls.length===0)throw Error('invalid tool calls');break;
 case 'artifact':requireState('running','cancelling');if(event.artifact.executionId!==current.executionId||event.artifact.attribution!=='unverified'||!Number.isSafeInteger(event.artifact.bytes)||event.artifact.bytes<0||event.artifact.bytes>1048576||!/^[a-f0-9]{64}$/.test(event.artifact.sha256))throw Error('invalid artifact');break;
 default:throw Error('unknown event');
 }return next;
}
