export interface Track {id:string;name:string;artists:string;album:string;cover:string;durationMs:number;unavailable?:boolean}
export interface Playlist {id:string;name:string;cover:string;total:number;trackIds:string[];importedAt:number}
export type PlayMode='order'|'shuffle'|'single'|'loop';
export interface Playback {queue:string[];currentId:string|null;position:number;mode:PlayMode;volume:number}
export const emptyPlayback=():Playback=>({queue:[],currentId:null,position:0,mode:'order',volume:.8});
export type MusicRecord={kind:'track';value:Track}|{kind:'playlist';value:Playlist}|{kind:'state';value:Playback};
