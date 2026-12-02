import {parseCSV} from './batch-catalog.js';
import {partCreateId} from './part-create-contract.js';
export const nativeImportFields=['ipn','name','description'] as const;
export type NativeImportField=typeof nativeImportFields[number];
export type NativeImportMapping=NativeImportField|'ignore'|'';
export type NativeImportPart={ipn:string;name:string;description:string};
export type NativeImportRow=NativeImportPart&{row:number;issues:string[];status:'unchecked'|'available'|'existing'|'unknown'|'invalid'};
const validText=(s:string,max:number,empty=false)=>s.length<=max&&(empty||!!s.trim())&&!/[\u0000-\u001f]/.test(s);
export function nativeImportColumns(csv:string){
 const [raw,...rows]=parseCSV(csv);
 if(!raw||!rows.length||rows.length>100||raw.length>50)throw Error('CSV 必须包含标题和 1–100 条数据，最多 50 列');
 const headers=raw.map(x=>x.trim());
 if(headers.some(x=>!x)||new Set(headers).size!==headers.length)throw Error('标题不能为空或重复');
 return {headers,rows};
}
export function defaultNativeImportMapping(headers:string[]):NativeImportMapping[]{
 const aliases:Record<string,NativeImportField>={ipn:'ipn',name:'name',description:'description','料号':'ipn','元件名称':'name','描述':'description'};
 return headers.map(h=>Object.hasOwn(aliases,h.toLowerCase())?aliases[h.toLowerCase()]:'');
}
export function nativeImportPreview(csv:string,mapping:NativeImportMapping[]):NativeImportRow[]{
 const {headers,rows}=nativeImportColumns(csv);
 if(mapping.length!==headers.length||mapping.some(m=>m!=='ignore'&&!nativeImportFields.includes(m as NativeImportField))||mapping.filter(m=>m==='ipn').length!==1||mapping.filter(m=>m==='name').length!==1||mapping.filter(m=>m==='description').length>1)throw Error('每列必须显式映射或忽略；IPN 和名称各映射一次');
 const result:NativeImportRow[]=rows.map((values,i)=>{
  const get=(k:NativeImportField)=>(values[mapping.indexOf(k)]??'').trim();
  const ipn=get('ipn'),name=get('name'),description=get('description'),issues:string[]=[];
  if(values.length!==headers.length)issues.push('列数不匹配');
  if(!validText(ipn,100))issues.push('IPN 无效');
  if(!validText(name,100))issues.push('名称无效');
  if(!validText(description,250,true))issues.push('描述无效');
  return {row:i+2,ipn,name,description,issues,status:issues.length?'invalid':'unchecked'};
 });
 const counts=new Map<string,number>();
 for(const r of result)if(r.ipn){const key=r.ipn.toLowerCase();counts.set(key,(counts.get(key)??0)+1)}
 for(const r of result)if((counts.get(r.ipn.toLowerCase())??0)>1){r.issues.push('文件内 IPN 重复');r.status='invalid'}
 return result;
}
// Only an exact, complete upstream lookup may report absence. A malformed or
// unexpectedly broad result is unknown, never evidence of a new identity.
export async function nativeImportIpnExists(ipn:string,list:(path:string,params:Record<string,string>)=>Promise<unknown[]>):Promise<boolean>{
 if(typeof ipn!=='string'||!validText(ipn,100)||ipn!==ipn.trim())throw Error('invalid IPN');
 const rows=await list('api/part/',{IPN:ipn});
 if(!Array.isArray(rows))throw Error('invalid exact IPN lookup');
 const ids=rows.map(raw=>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('invalid Part record');
  const r=raw as Record<string,unknown>;
  if(r.IPN!==ipn)throw Error('invalid exact IPN lookup');
  return partCreateId(r.pk);
 });
 if(new Set(ids).size!==ids.length)throw Error('duplicate Part record');
 return ids.length>0;
}
export function selectNativeImportRows(rows:NativeImportRow[],selected:number[]):NativeImportPart[]{
 if(!selected.length||new Set(selected).size!==selected.length)throw Error('invalid batch selection');
 const picked=rows.filter(r=>selected.includes(r.row));
 if(picked.length!==selected.length||picked.some(r=>r.status!=='available'||r.issues.length))throw Error('unverified batch row');
 return picked.map(({ipn,name,description})=>({ipn,name,description}));
}
