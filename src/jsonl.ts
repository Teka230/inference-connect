/** Bounded UTF-8 JSON Lines decoder. Input must be bytes, not decoded strings. */
export async function* readJsonLines(source:AsyncIterable<Uint8Array>,maxFrameBytes=65536):AsyncGenerator<unknown>{
 if(!Number.isSafeInteger(maxFrameBytes)||maxFrameBytes<1||maxFrameBytes>8388608)throw Error('invalid frame limit');
 const decoder=new TextDecoder('utf-8',{fatal:true});let parts:Buffer[]=[];let size=0;
 function append(b:Buffer){if(size+b.length>maxFrameBytes)throw Error('JSONL frame too large');if(b.length){parts.push(Buffer.from(b));size+=b.length;}}
 function parse():unknown{const b=Buffer.concat(parts,size);parts=[];size=0;return JSON.parse(decoder.decode(b));}
 for await(const raw of source){
  if(!(raw instanceof Uint8Array))throw Error('expected byte stream');
  const b=Buffer.from(raw.buffer,raw.byteOffset,raw.byteLength);let start=0;
  for(let i=0;i<b.length;i++)if(b[i]===10){append(b.subarray(start,i));yield parse();start=i+1;}
  append(b.subarray(start));
 }
 if(size)yield parse();
}
