// Model output controls both verification and proposed writes. JSON.parse
// silently keeps the last occurrence of a key, including escaped aliases.
// Validate the syntax first, then check keys per object, never inside text.
export class DuplicateField extends Error {
  constructor(){super("交付响应存在重复字段");}
}

export function parseDeliveryJson(source:string){
  const parsed=JSON.parse(source);
  const objects:Set<string>[]=[];
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(ch==="{")objects.push(new Set());
    else if(ch==="}")objects.pop();
    else if(ch==='"'){
      const start=i++;
      for(;i<source.length&&source[i]!=='"';i++)if(source[i]==="\\")i++;
      let next=i+1;
      while(next<source.length&&/\s/.test(source[next]))next++;
      if(source[next]!==":")continue;
      const key=JSON.parse(source.slice(start,i+1)),fields=objects.at(-1)!;
      if(fields.has(key))throw new DuplicateField();
      fields.add(key);
    }
  }
  return parsed;
}
