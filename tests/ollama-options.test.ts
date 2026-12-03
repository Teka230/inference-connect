import test from 'node:test';
import assert from 'node:assert/strict';
import {createOllamaOptions,readDeclaredContext} from '../src/ollama-options.ts';
import {parseInferenceControls} from '../src/validation.ts';
test('maps every allowlisted override without injecting defaults, including zero and empty stop list',()=>{
 const map=createOllamaOptions();assert.equal(map(undefined,null),undefined);assert.equal(map({reasoning:'high'},null),undefined);assert.deepEqual(map({temperature:0,topK:0,topP:0.9,minP:0,seed:0,contextTokens:4096,maxOutputTokens:256,repeatPenalty:1.1,repeatLastN:-1,presencePenalty:-0.5,frequencyPenalty:0.5,stopSequences:[]},8192),{temperature:0,top_k:0,top_p:0.9,min_p:0,seed:0,num_ctx:4096,num_predict:256,repeat_penalty:1.1,repeat_last_n:-1,presence_penalty:-0.5,frequency_penalty:0.5,stop:[]});
});
test('strict control validation rejects invalid numbers, unlimited output, unknown or hardware options',()=>{
 for(const c of [{temperature:NaN},{topP:Infinity},{topK:1.5},{seed:-1},{maxOutputTokens:-1},{contextTokens:0},{repeatPenalty:0},{presencePenalty:3},{repeatLastN:-2},{stopSequences:['']},{stopSequences:['x'.repeat(1025)]},{stopSequences:Array(1)},{num_gpu:1},{options:{seed:3}},{temperature:null}])assert.throws(()=>parseInferenceControls(c));
 assert.deepEqual(parseInferenceControls({}),{});
});
test('declared context and explicit host ceilings are independent and fail closed',()=>{
 const map=createOllamaOptions({maxContextTokens:4096,maxOutputTokens:512});assert.throws(()=>map({contextTokens:4096},null));assert.throws(()=>map({contextTokens:4097},8192));assert.throws(()=>map({contextTokens:4096},2048));assert.throws(()=>map({maxOutputTokens:513},8192));assert.throws(()=>map({contextTokens:2048,repeatLastN:2049},8192));assert.deepEqual(map({contextTokens:4096,maxOutputTokens:512},8192),{num_ctx:4096,num_predict:512});assert.throws(()=>createOllamaOptions({maxContextTokens:1,maxOutputTokens:-1}));
 assert.equal(readDeclaredContext({model_info:{'general.architecture':'x','x.context_length':8192}}),8192);assert.equal(readDeclaredContext({model_info:{'x.context_length':8192}}),null);
});
