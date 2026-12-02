import type { WorldBookConfig, WorldBookEntry } from './settings-types';

export interface IdentitySource {name:string; bio:string; customSetting:string; gender?:string; age?:string|number; occupation?:string}
export function toFloatIdentity(id:string, source:IdentitySource) {
  return {id,name:source.name,bio:source.bio,customSettings:source.customSetting,gender:source.gender??'',age:source.age==null?'':String(source.age),occupation:source.occupation??''};
}
export interface BookSource {id:string;name:string;description:string;enabled:boolean;createdAt:number;updatedAt:number}
export interface EntrySource {id:string;lorebookId:string;title:string;content:string;primaryKeys:string[];enabled:boolean;constant:boolean;regex?:boolean;useProbability?:boolean;probability?:number;priority:number;insertionPosition:'before-profile'|'after-profile'|'before-conversation'|'after-conversation'|'at-depth';insertionDepth?:number;role?:'system'|'user'|'assistant'}
// Explicit compatibility boundary: ambiguous legacy positions require user migration,
// not invented Float semantics. Caller supplies only books mounted in current space.
export function toFloatBooks(books:readonly BookSource[], entries:readonly EntrySource[]):WorldBookConfig[] {
  const grouped=new Map<string,EntrySource[]>();
  for(const entry of entries){const group=grouped.get(entry.lorebookId)??[];group.push(entry);grouped.set(entry.lorebookId,group);}
  return books.filter(b=>b.enabled).map(b=>({id:b.id,name:b.name,description:b.description,createdAt:b.createdAt,updatedAt:b.updatedAt,entries:(grouped.get(b.id)??[]).map(e=>{
    const position:WorldBookEntry['position']=e.insertionPosition==='before-profile'?0:e.insertionPosition==='after-profile'?1:e.insertionPosition==='at-depth'?4:4;
    if(e.enabled&&(e.insertionPosition==='before-conversation'||e.insertionPosition==='after-conversation')) throw new Error(`Unmapped legacy position: ${e.id}`);
    if(e.enabled&&e.primaryKeys.some(k=>k.includes(','))) throw new Error(`Ambiguous Float keyword separator: ${e.id}`);
    return {uid:e.id,key:e.primaryKeys.join(','),content:e.content,comment:e.title,use_regex:!!e.regex,disable:!e.enabled,constant:e.constant,position,depth:e.insertionDepth,role:e.role==='user'?1:e.role==='assistant'?2:0,insertion_order:-e.priority,useProbability:e.useProbability,probability:e.probability};
  })}));
}
// Recall and scope selection remain outside this adapter. Do not retrieve all memory here.
export function toFloatMemoryInputs(selected:{core:string;long:string}) {
  return {coreMemories:selected.core,longTermMemories:selected.long};
}
