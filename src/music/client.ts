import type {Track,Playlist} from './types';
export class MusicRequestError extends Error {constructor(public code:string,message:string){super(message);}}
export async function musicRequest<T>(op:string,params:Record<string,string>,signal?:AbortSignal):Promise<T>{
 const timeout=AbortSignal.timeout(20000);const controller=new AbortController();const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});timeout.addEventListener('abort',abort,{once:true});
 try{if(signal?.aborted)controller.abort();const r=await fetch('/api/music?'+new URLSearchParams({op,...params}),{signal:controller.signal});const b=await r.json();if(!r.ok)throw new MusicRequestError(b.code||'HTTP',b.message||`音乐服务 HTTP ${r.status}`);return b;}catch(e){if(signal?.aborted)throw new MusicRequestError('CANCELLED','已取消导入。');if(timeout.aborted)throw new MusicRequestError('TIMEOUT','音乐服务请求超时，请重试。');throw e;}finally{signal?.removeEventListener('abort',abort);timeout.removeEventListener('abort',abort);}
}
export function extractShare(text:string){const match=text.match(/https?:\/\/[^\s<>"“”]+/gi)?.find(s=>{try{return ['music.163.com','y.music.163.com','m.music.163.com','163cn.tv'].includes(new URL(s).hostname);}catch{return false;}});if(!match)throw new MusicRequestError('INVALID_LINK','请粘贴网易云歌曲或歌单分享链接。');return match.replace(/[，。；！、）)\]}]+$/g,'');}
export async function resolveShare(text:string,signal?:AbortSignal){return musicRequest<{kind:'song'|'playlist';id:string}>('resolve',{url:extractShare(text)},signal);}
export const getPlaylist=(id:string,signal?:AbortSignal)=>musicRequest<Omit<Playlist,'importedAt'>>('playlist',{id},signal);
export const getSongs=(ids:string[],signal?:AbortSignal)=>musicRequest<{tracks:Track[]}>('songs',{ids:ids.join(',')},signal);
