import {useEffect} from 'react';
import {db} from './store';
import {cloudConfigured,hasCloudIdentity} from './cloudIdentity';
import {isChatOpening,onChatOpenIdle} from './chatOpenGate';
import {importBackgroundReplies} from './backgroundReplyImport';

/** Foreground reconciliation only. The service worker never opens IndexedDB or
 * generates AI text. A background executor must persist replies before push. */
export function BackgroundReplyReconciler(){
 useEffect(()=>{
  if(!cloudConfigured())return;
  let disposed=false,working=false;
  const reconcile=async()=>{
   if(disposed||working||document.visibilityState!=='visible'||!hasCloudIdentity())return;
   // Never start a backfill while the user is opening a chat: the import
   // holds write transactions that used to stall the history read for
   // seconds. Deferred, not dropped — it runs once the open settles.
   if(isChatOpening()){onChatOpenIdle(()=>{void reconcile();});return;}
   working=true;
   try{
    const rows=await db.conversations.toArray();
    for(const conversation of rows){
     // Stop between conversations if a chat starts opening mid-pass: the
     // remaining conversations are re-fetched on the next tick or resume.
     if(disposed||document.visibilityState!=='visible'||isChatOpening())break;
     try{await importBackgroundReplies(conversation.id);}
     catch{/* Network errors do not block ordinary local chat; retry on next foreground pass. */}
    }
   }finally{working=false;}
  };
  const onResume=()=>{if(document.visibilityState==='visible')void reconcile();};
  void reconcile();
  document.addEventListener('visibilitychange',onResume);
  window.addEventListener('pageshow',onResume);
  window.addEventListener('focus',onResume);
  const timer=window.setInterval(()=>{void reconcile();},60000);
  return()=>{disposed=true;window.clearInterval(timer);
   document.removeEventListener('visibilitychange',onResume);
   window.removeEventListener('pageshow',onResume);
   window.removeEventListener('focus',onResume);
  };
 },[]);
 return null;
}
