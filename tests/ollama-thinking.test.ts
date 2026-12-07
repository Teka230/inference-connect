import test from 'node:test';
import assert from 'node:assert/strict';
import {readOllamaThinking,requireOllamaThinking} from '../src/ollama-thinking.ts';
import {parseEvent} from '../src/validation.ts';
test('thinking metadata distinguishes absent, malformed, false-only, always-on and exact levels',()=>{
 assert.deepEqual(readOllamaThinking({}),{state:'unknown'});
 for(const thinking of [null,{values:[],default:false},{values:[true,true],default:true},{values:[1],default:1},{values:['low'],default:'high'}])assert.deepEqual(readOllamaThinking({thinking}),{state:'invalid'});
 const off=readOllamaThinking({thinking:{values:[false],default:false}});requireOllamaThinking(off,false);assert.throws(()=>requireOllamaThinking(off,true));
 const on=readOllamaThinking({thinking:{values:[true],default:true}});requireOllamaThinking(on,true);assert.throws(()=>requireOllamaThinking(on,false));
 const levels=readOllamaThinking({thinking:{values:['minimal','intense'],default:'minimal'}});requireOllamaThinking(levels,'intense');assert.throws(()=>requireOllamaThinking(levels,'high'));assert.throws(()=>requireOllamaThinking(levels,false));requireOllamaThinking({state:'unknown'},null);
});
test('reasoning and generation metadata are strictly validated',()=>{
 const base={schemaVersion:'execution-event/v1',executionId:'r',seq:3,at:'2026-12-03T12:00:00.000Z'};
 assert.equal(parseEvent({...base,kind:'reasoning_delta',text:'trace'}).kind,'reasoning_delta');assert.throws(()=>parseEvent({...base,kind:'reasoning_delta',text:4}));
 const result={servedModel:'fixture:latest',finishReason:'length',usage:{outputTokens:42},reasoningTraceObserved:true};assert.deepEqual(parseEvent({...base,kind:'completed',result}),{...base,kind:'completed',result});
 assert.throws(()=>parseEvent({...base,kind:'completed',result:{...result,usage:{outputTokens:-1}}}));assert.throws(()=>parseEvent({...base,kind:'text_delta',text:'x',result}));
});
