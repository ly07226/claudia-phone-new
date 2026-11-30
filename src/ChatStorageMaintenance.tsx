import Dexie from 'dexie';
import {collectUnreachableChatData} from './chatGarbageCollection';
import {useEffect} from 'react';
import {db,usePhone} from './store';
import {backupIsLocked} from './backupGate';
import {acquireAutomationScheduler} from './automationSchedulerLease';
import {automationStatus} from './automationQueue';
import {migrateCanonicalChatBodies,collectUnreferencedChatBodies,rescanCanonicalChatBodies} from './canonicalChatBodies';

/** Local storage work only, no model calls. Never holds a write transaction
 * while waiting for idle, keyboard input, another page, or a network response. */
function startMaintenance(){
 let stopped=false,running=false,done=false,graphDone=false,gcAfter:string|undefined;
 let controller:AbortController|undefined;
 let timer:ReturnType<typeof setTimeout>|undefined,idle:number|undefined;
 const admitted=()=>!stopped&&!document.hidden&&!backupIsLocked()&&usePhone.getState().activeApp!=='聊天'&&!document.activeElement?.matches('input,textarea,[contenteditable="true"]');
 const schedule=()=>{
  if(stopped||done||timer!==undefined||idle!==undefined)return;
  if(typeof requestIdleCallback==='function')idle=requestIdleCallback(()=>{idle=undefined;void run();},{timeout:2000});
  else timer=setTimeout(()=>{timer=undefined;void run();},200);
 };
 const run=async()=>{
  if(stopped||done||running)return;
  if(!admitted()){timer=setTimeout(()=>{timer=undefined;schedule();},1000);return;}
  if(!db.isOpen()||db.verno!==10)return;
  running=true;controller=new AbortController();
  try{
   const result=await migrateCanonicalChatBodies(db,{batches:1,admitted,signal:controller.signal});
   if(stopped)return;
   if(result.state==='owned'){timer=setTimeout(()=>{timer=undefined;schedule();},1000);return;}
   if(result.state==='complete'){
    if(!graphDone){
     const graph=await collectUnreachableChatData(db,{admitted,limit:128});
     if(graph.state==='paused'){
      if(graph.reason==='legacy')await rescanCanonicalChatBodies(db);
      timer=setTimeout(()=>{timer=undefined;schedule();},1000);return;
     }
     graphDone=graph.state==='capacity'||graph.remaining===0;
     if(!graphDone)return;
    }
    if(!admitted())return;
    // Only text with ZERO actual references is collectible. No timeline,
    // snapshot, reply version, memory source or original message is deleted.
    const gc=await collectUnreferencedChatBodies(db,16,gcAfter);gcAfter=gc.nextCursor;done=gc.done;
    if(done)automationStatus('chat-storage',{state:'completed'});
   }
  }catch(error){
   if(backupIsLocked()||controller?.signal.aborted){schedule();return;}
   done=true;
   const name=error instanceof Error&&['QuotaExceededError','TransactionInactiveError','DatabaseClosedError','AbortError'].includes(error.name)?error.name:'StorageError';
   console.warn('Chat storage maintenance paused',name);
   automationStatus('chat-storage',{state:'failed',reason:`聊天存储整理未完成（${name}）；原记录及已提交进度保留，重新打开后可恢复。`});
  }finally{running=false;if(!stopped&&!done)schedule();}
 };
 const wake=()=>{if(!admitted())controller?.abort();if(!stopped&&!done)schedule();};
 const unsubscribePhone=usePhone.subscribe(wake);
 document.addEventListener('focusin',wake);
 const changed=(parts:Record<string,unknown>)=>{
  if(stopped)return;
  const prefix=`idb://${db.name}/`;
  if(Object.keys(parts).some(key=>['messages','messageVariants','messageRevisions','pathNodes','conversationSnapshots'].some(table=>key.startsWith(prefix+table+'/')))){
   done=false;graphDone=false;gcAfter=undefined;schedule();
  }
 };
 Dexie.on('storagemutated',changed);
 document.addEventListener('visibilitychange',wake);window.addEventListener('pageshow',wake);window.addEventListener('focus',wake);schedule();
 return {wake,stop:()=>{stopped=true;controller?.abort();unsubscribePhone();document.removeEventListener('focusin',wake);Dexie.on('storagemutated').unsubscribe(changed);if(timer!==undefined)clearTimeout(timer);if(idle!==undefined&&typeof cancelIdleCallback==='function')cancelIdleCallback(idle);document.removeEventListener('visibilitychange',wake);window.removeEventListener('pageshow',wake);window.removeEventListener('focus',wake);}};
}
export function ChatStorageMaintenance(){
 const ready=usePhone(state=>state.ready);
 useEffect(()=>ready?acquireAutomationScheduler('chat-storage',startMaintenance):undefined,[ready]);
 return null;
}
