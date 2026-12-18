import {useSyncExternalStore} from 'react';
import {claimMusicAudio,releaseMusicAudio,ownsMusicAudio} from '../AudioKeepAliveSettings';
import {musicRequest} from './client';
import {readLibrary,savePlayback} from './storage';
import {emptyPlayback,type Playback,type PlayMode,type Track} from './types';
interface Snapshot extends Playback {playing:boolean;loading:boolean;duration:number;error:string;storageError:string}
let state:Snapshot={...emptyPlayback(),playing:false,loading:false,duration:0,error:'',storageError:''};
const listeners=new Set<()=>void>();const tracks=new Map<string,Track>();
let audio:HTMLAudioElement|undefined,initialized:Promise<void>|undefined,request=0,abort:AbortController|undefined;
let desiredPlayback=false;
let expiresAt=0,retried=false,lastSave=0,sourceId:string|null=null,restoreAt:number|null=null,persistChain=Promise.resolve();
let channel:BroadcastChannel|undefined;
function publish(patch:Partial<Snapshot>){state={...state,...patch};listeners.forEach(f=>f());}
export const getMusicSnapshot=()=>state;
export function useMusic<T>(select:(s:Snapshot)=>T){return useSyncExternalStore(f=>{listeners.add(f);return()=>listeners.delete(f);},()=>select(state));}
export function getMusicTrack(id:string|null){return id?tracks.get(id):undefined;}
function persisted():Playback {const {queue,currentId,position,mode,volume}=state;return {queue:[...queue],currentId,position,mode,volume};}
export function checkpointMusic(){const value=persisted();lastSave=Date.now();persistChain=persistChain.catch(()=>{}).then(()=>savePlayback(value)).then(()=>{if(state.storageError)publish({storageError:''});}).catch(()=>publish({storageError:'播放进度保存失败，歌单仍保留。请检查存储空间。'}));return persistChain;}
export async function refreshMusicLibrary(){const library=await readLibrary();tracks.clear();library.tracks.forEach(t=>tracks.set(t.id,t));return library;}
export function initializeMusic(){if(initialized)return initialized;initialized=(async()=>{const l=await refreshMusicLibrary();const p=l.playback;publish({...p,queue:p.queue.filter(id=>tracks.has(id)),currentId:p.currentId&&tracks.has(p.currentId)?p.currentId:null,mode:['order','shuffle','single','loop'].includes(p.mode)?p.mode:'order',position:Number.isFinite(p.position)?Math.max(0,p.position):0,volume:Math.min(1,Math.max(0,p.volume)),playing:false});
 window.addEventListener('pagehide',()=>{void checkpointMusic();});
 if('BroadcastChannel'in window){const {db}=await import('../store');channel=new BroadcastChannel('netease-player:'+db.name);channel.onmessage=e=>{if(e.data==='playing')pauseMusic();};}
})().catch(e=>{initialized=undefined;publish({error:'音乐数据读取失败，请重新打开音乐。'});throw e;});return initialized;}
function element(){if(audio)return audio;audio=claimMusicAudio();audio.preload='metadata';
 audio.addEventListener('timeupdate',()=>{if(!ownsMusicAudio()||sourceId!==state.currentId||!sourceId)return;publish({position:audio!.currentTime});if(Date.now()-lastSave>5000)void checkpointMusic();updatePosition();});
 audio.addEventListener('loadedmetadata',()=>{if(!ownsMusicAudio()||sourceId!==state.currentId||!sourceId)return;const duration=Number.isFinite(audio!.duration)?audio!.duration:0;publish({duration});if(restoreAt!==null){audio!.currentTime=Math.min(restoreAt,Math.max(0,duration-.1));restoreAt=null;}updatePosition();});
 audio.addEventListener('playing',()=>{if(ownsMusicAudio()&&desiredPlayback&&sourceId===state.currentId&&sourceId){publish({playing:true,loading:false});channel?.postMessage('playing');if('mediaSession'in navigator)navigator.mediaSession.playbackState='playing';}});
 audio.addEventListener('pause',()=>{if(ownsMusicAudio()&&audio!.paused){if(!state.loading&&!audio!.ended)desiredPlayback=false;publish({playing:false});void checkpointMusic();if('mediaSession'in navigator)navigator.mediaSession.playbackState='paused';}});
 audio.addEventListener('ended',()=>{if(ownsMusicAudio()&&desiredPlayback&&audio!.ended&&sourceId===state.currentId)void advanceMusic(1,true);});
 audio.addEventListener('error',()=>{if(!ownsMusicAudio()||!desiredPlayback)return;sourceId=null;if(!retried&&expiresAt&&Date.now()>=expiresAt){retried=true;void startTrack(state.currentId!,state.position,false);return;}publish({playing:false,loading:false,error:'音频加载失败，可能是网络、版权或地址失效。请点击播放重试。'});});
 installMediaSession();return audio;
}
function installMediaSession(){if(!('mediaSession'in navigator))return;const actions:Partial<Record<MediaSessionAction,MediaSessionActionHandler>>={play:()=>void playMusic(),pause:()=>pauseMusic(),previoustrack:()=>void advanceMusic(-1),nexttrack:()=>void advanceMusic(1),seekto:d=>{seekMusic(d.seekTime??0);void checkpointMusic();},seekbackward:d=>seekMusic(state.position-(d.seekOffset??10)),seekforward:d=>seekMusic(state.position+(d.seekOffset??10))};for(const [action,handler]of Object.entries(actions))try{navigator.mediaSession.setActionHandler(action as MediaSessionAction,handler!);}catch{/* Optional browser capability. */}}
function updateMetadata(){const t=getMusicTrack(state.currentId);if(!t||!('mediaSession'in navigator)||!('MediaMetadata'in window))return;try{navigator.mediaSession.metadata=new MediaMetadata({title:t.name,artist:t.artists,album:t.album,artwork:t.cover?[{src:t.cover}]:[]});}catch{/* System metadata is optional. */}}
function updatePosition(){if(!('mediaSession'in navigator)||!navigator.mediaSession.setPositionState||state.duration<=0)return;try{navigator.mediaSession.setPositionState({duration:state.duration,position:Math.min(state.duration,state.position),playbackRate:1});}catch{/* Some Safari versions lack this capability. */}}
async function startTrack(id:string,position=0,resetRetry=true){const token=++request;abort?.abort();abort=new AbortController();const a=element();if(!ownsMusicAudio())claimMusicAudio();a.pause();desiredPlayback=true;sourceId=null;expiresAt=0;if(resetRetry)retried=false;publish({currentId:id,position,loading:true,playing:false,duration:0,error:''});void checkpointMusic();updateMetadata();
 try{if(!tracks.has(id))throw Error('歌曲已删除，请重新选择。');const r=await musicRequest<{url:string;expiresAt:number}>('play',{id},abort.signal);if(token!==request)return;sourceId=id;expiresAt=r.expiresAt;restoreAt=position;a.src=r.url;a.volume=state.volume;a.load();await a.play();}
 catch(e){if(token!==request)return;publish({loading:false,playing:false,error:e instanceof DOMException&&e.name==='NotAllowedError'?'歌曲已准备好，请再次点击播放以授权 Safari 音频。':state.error||(e instanceof Error?e.message:'播放失败，请重试。')});}
}
export async function playMusic(id?:string,queue?:string[]){await initializeMusic();if(queue)publish({queue:queue.filter(i=>tracks.has(i))});const target=id||state.currentId||state.queue[0];if(!target){publish({error:'请先导入并选择歌曲。'});return;}
 if(!state.queue.includes(target))publish({queue:[...state.queue,target]});if(target===state.currentId&&sourceId===target&&audio&&ownsMusicAudio()&&Date.now()<expiresAt){try{desiredPlayback=true;await audio.play();publish({error:''});}catch{publish({error:'浏览器未允许播放，请点击播放重试。'});}return;}
 await startTrack(target,target===state.currentId?state.position:0);
}
export function pauseMusic(){desiredPlayback=false;++request;abort?.abort();if(audio&&ownsMusicAudio())audio.pause();publish({playing:false,loading:false});void checkpointMusic();}
export function seekMusic(position:number){const end=state.duration||((getMusicTrack(state.currentId)?.durationMs||0)/1000);const at=Math.min(end,Math.max(0,position));publish({position:at});if(audio&&sourceId&&ownsMusicAudio()&&audio.readyState>0)audio.currentTime=at;else restoreAt=at;if(Date.now()-lastSave>1000)void checkpointMusic();updatePosition();}
export function setMusicMode(mode:PlayMode){publish({mode});void checkpointMusic();}
export function setMusicVolume(volume:number){const v=Math.max(0,Math.min(1,volume));publish({volume:v});if(audio&&ownsMusicAudio())audio.volume=v;void checkpointMusic();}
export function nextTrackIndex(length:number,current:number,mode:PlayMode,direction:number,ended:boolean,random=Math.random){if(!length)return -1;if(ended&&mode==='single')return current;if(mode==='shuffle'&&length>1){const n=Math.floor(Math.min(.999999,Math.max(0,random()))*(length-1));return n>=current?n+1:n;}const next=current+direction;if(next>=0&&next<length)return next;if(mode==='loop'||!ended&&direction<0)return(next+length)%length;return -1;}
export async function advanceMusic(direction=1,ended=false){const index=nextTrackIndex(state.queue.length,state.queue.indexOf(state.currentId||''),state.mode,direction,ended);if(index<0){pauseMusic();publish({position:state.duration,error:ended?'播放列表已结束。':''});return;}const next=state.queue[index];if(next===state.currentId&&sourceId===next&&Date.now()<expiresAt){seekMusic(0);await playMusic();return;}await startTrack(next,0);}
export async function removeFromMusic(id:string){if(state.currentId===id){pauseMusic();sourceId=null;publish({currentId:null,position:0,duration:0});if(audio)releaseMusicAudio();if('mediaSession'in navigator){navigator.mediaSession.metadata=null;navigator.mediaSession.playbackState='none';}}tracks.delete(id);publish({queue:state.queue.filter(i=>i!==id)});await checkpointMusic();}
export function clearMusicPlayback(){pauseMusic();sourceId=null;publish({...emptyPlayback(),duration:0});if(audio)releaseMusicAudio();void checkpointMusic();}
