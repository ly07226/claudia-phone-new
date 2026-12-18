import {getPlaylist,getSongs,resolveShare,MusicRequestError} from './client';
import {saveImport} from './storage';
import type {Track,Playlist} from './types';
let busy=false;
export async function importMusic(text:string,progress:(done:number,total:number)=>void,signal?:AbortSignal){
 if(busy)throw new MusicRequestError('IMPORT_BUSY','已有导入正在进行。');busy=true;
 try{const target=await resolveShare(text,signal);let p:Omit<Playlist,'importedAt'>|undefined;let ids=[target.id];if(target.kind==='playlist'){p=await getPlaylist(target.id,signal);ids=p.trackIds;}progress(0,ids.length);const tracks:Track[]=[];
 for(let i=0;i<ids.length;i+=100){if(signal?.aborted)throw new MusicRequestError('CANCELLED','已取消导入。');const batch=ids.slice(i,i+100);const result=await getSongs(batch,signal);if(result.tracks.length!==batch.length||result.tracks.some((t,n)=>t.id!==batch[n]))throw new MusicRequestError('INCOMPLETE','歌曲返回不完整，原有歌单保持不变。');tracks.push(...result.tracks);progress(Math.min(i+100,ids.length),ids.length);await new Promise(r=>setTimeout(r,0));}
 if(signal?.aborted)throw new MusicRequestError('CANCELLED','已取消导入。');await saveImport(tracks,p?{...p,importedAt:Date.now()}:undefined);return {count:tracks.length,name:p?.name||tracks[0]?.name||'空歌单'};
 }finally{busy=false;}
}
