/** Optional read-only benchmark observer. No history, identifiers or persistent
 * telemetry are recorded. With no observer normal reads retain no samples. */
export type ChatReadSample={phase:string;durationMs:number;validationMs:number;rows:number;legacy:boolean;startedAtMs?:number};
const observers=new Set<(sample:ChatReadSample)=>void>();
export function observeChatReadPerformance(observer:(sample:ChatReadSample)=>void){observers.add(observer);return()=>{observers.delete(observer);};}
export function startChatReadMeasurement(){
 if(!observers.size)return;
 const start=performance.now();let validationMs=0;
 return {validate:async<T>(check:()=>Promise<T>)=>{const at=performance.now();try{return await check();}finally{validationMs+=performance.now()-at;}},finish:(rows:number,legacy:boolean)=>{const sample:ChatReadSample={phase:'display-page',durationMs:performance.now()-start,validationMs,rows,legacy};for(const observer of observers){try{observer(sample);}catch{/* Observation cannot change read results. */}}}};
}
/** Optional phase clock shared by send/read benchmarks. Samples never contain
 * message text, credentials, IDs or persisted state. */
export function measureChatPhase(phase:string){
 if(!observers.size)return;
 const started=performance.now();return (rows=0)=>{const sample={phase,startedAtMs:started,durationMs:performance.now()-started,validationMs:0,rows,legacy:false} as ChatReadSample;for(const observer of observers){try{observer(sample);}catch{}}};
}
