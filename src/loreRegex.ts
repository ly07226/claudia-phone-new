import {regexFromString} from './promptAssembler';
/** Same parser as native preset activation; no separate regex runtime. */
export function compileLoreRegex(value:string,_caseSensitive=false){const re=regexFromString(value.startsWith('/')?value:`/${value}/i`);if(!re)throw Error('正则无效');return re;}
export function regexError(keys:string[],caseSensitive=false){try{for(const k of keys)compileLoreRegex(k,caseSensitive);return '';}catch{return '正则无效：请检查表达式、斜线和 flags。';}}
export interface RegexJob {
  id: string;
  text: string;
  primary: string[];
  secondary: string[];
  caseSensitive: boolean;
  spans?: {id:string;role:"user"|"assistant";start:number;end:number}[];
}
export interface RegexHits {
  matches?: {id:string;role:"user"|"assistant"}[];
  crossMessageMatch?: boolean;
  primary: boolean[];
  secondary: boolean[];
  error?: string;
}

export async function evaluateRegex(jobs:RegexJob[]):Promise<Record<string,RegexHits>>{
 return Object.fromEntries(jobs.map(j=>{try{return [j.id,{primary:j.primary.map(k=>compileLoreRegex(k,j.caseSensitive).test(j.text)),secondary:j.secondary.map(k=>compileLoreRegex(k,j.caseSensitive).test(j.text))}];}catch{return [j.id,{primary:[],secondary:[],error:'正则无效'}];}}));
}
