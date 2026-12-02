import test from 'node:test';
import assert from 'node:assert/strict';
import {parseEvent,parseArtifact,parseUsagePolicy,parseInvocation} from '../src/validation.ts';
const at='2026-12-02T12:00:00.000Z';
const base={schemaVersion:'execution-event/v1',executionId:'r',seq:1,at,kind:'started'};
test('events reject unknown fields, invalid times, unknown kinds and unsafe sequences',()=>{
 for(const patch of [{extra:1},{at:'2026-02-30T00:00:00.000Z'},{kind:'bogus'},{seq:0},{seq:Infinity}])assert.throws(()=>parseEvent({...base,...patch}));
 assert.deepEqual(parseEvent(base),base);
});
test('event variants require their own payload',()=>{
 assert.throws(()=>parseEvent({...base,kind:'approval_required'}));
 assert.throws(()=>parseEvent({...base,kind:'text_delta',text:4}));
 assert.throws(()=>parseEvent({...base,kind:'reconciled',remoteState:'created'}));
});
test('artifact validates digest, byte count and attribution',()=>{
 const a={schemaVersion:'artifact/v1',id:'a',executionId:'r',nativeTurnRef:null,mediaType:'image/png',bytes:5,sha256:'a'.repeat(64),origin:'response',attribution:'unverified',contentRef:'blob'};
 assert.deepEqual(parseArtifact(a),a);
 for(const patch of [{bytes:-1},{sha256:'x'},{attribution:'trusted'}])assert.throws(()=>parseArtifact({...a,...patch}));
});
test('invalid policy and invocation fail closed',()=>{
 for(const v of [null,{},[],{schemaVersion:'usage-policy/v1',decision:'allowed'}]){assert.throws(()=>parseUsagePolicy(v));assert.throws(()=>parseInvocation(v));}
});
