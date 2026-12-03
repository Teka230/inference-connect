import test from 'node:test';
import assert from 'node:assert/strict';
import {availableGenerationModes,buildOllamaGenerate,normalizeGenerateFrame} from '../src/ollama-generate.ts';
import {isGenerationMode} from '../src/generation-mode.ts';
const caps=['completion','insert'];
test('explicit completion and raw preserve input and system without implicit defaults',()=>{
 assert.deepEqual(buildOllamaGenerate('  hi\n',{mode:'completion'},{system:'instructions'},caps),{prompt:'  hi\n',system:'instructions'});
 assert.deepEqual(buildOllamaGenerate('  hi\n',{mode:'raw'},undefined,caps),{prompt:'  hi\n',raw:true});
});
test('infill sends exact prefix and suffix only when insert is advertised',()=>{
 assert.deepEqual(availableGenerationModes(caps),['completion','raw','infill']);assert.deepEqual(availableGenerationModes(['completion']),['completion','raw']);assert.deepEqual(availableGenerationModes(['embedding']),[]);
 assert.deepEqual(buildOllamaGenerate('const x = ',{mode:'infill',suffix:';\n'},undefined,caps),{prompt:'const x = ',suffix:';\n'});
 assert.throws(()=>buildOllamaGenerate('x',{mode:'infill',suffix:'y'},undefined,['completion']));
});
test('rejects unknown mode keys, empty suffix and ambiguous history/system combinations',()=>{
 for(const x of [{mode:'chat'},{mode:'raw',suffix:'x'},{mode:'infill',suffix:''},{mode:'infill',suffix:'\0'},{mode:'completion',raw:true},null])assert.equal(isGenerationMode(x),false);
 for(const mode of [{mode:'raw'},{mode:'infill',suffix:'z'}] as const)assert.throws(()=>buildOllamaGenerate('x',mode,{system:'y'},caps));
 assert.throws(()=>buildOllamaGenerate('x',{mode:'completion'},{history:[{}]},caps));
});
test('aggregate UTF-8 bytes include suffix and system',()=>{
 assert.throws(()=>buildOllamaGenerate('x',{mode:'infill',suffix:'é'.repeat(131072)},undefined,caps));
 assert.throws(()=>buildOllamaGenerate('x',{mode:'completion'},{system:'é'.repeat(131072)},caps));
 assert.deepEqual(buildOllamaGenerate('x',{mode:'infill',suffix:' '},undefined,caps),{prompt:'x',suffix:' '});
});
test('normalize generate frame preserves final metadata and separate thinking; drops deprecated context',()=>{
 assert.deepEqual(normalizeGenerateFrame({model:'fixture:latest',response:'answer',thinking:'trace',done:true,done_reason:'stop',eval_count:3,context:[1,2]}),{model:'fixture:latest',done:true,done_reason:'stop',eval_count:3,message:{role:'assistant',content:'answer',thinking:'trace'}});
 assert.deepEqual(normalizeGenerateFrame({response:'',done:false}),{done:false,message:{role:'assistant',content:''}});
});
test('does not silently reinterpret chat frames, errors or tool outputs as generation text',()=>{
 for(const raw of [null,{message:{content:'x'}},{response:'x',error:'bad'},{response:'x',message:{}},{response:7},{response:'x',tool_calls:[]}])assert.throws(()=>normalizeGenerateFrame(raw));
});
