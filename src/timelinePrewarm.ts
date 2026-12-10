import {db} from './store';
import {isChatOpening,onChatOpenIdle} from './chatOpenGate';
import {isTimelinePlanCancelled,planTimelineProjection} from './timelines';
import {cacheVerifiedTimeline,cacheReferenceProjection,cachedTimelineProjection} from './timelineReadCache';

/** Pre-warm the timeline projection for the most recent conversations while
 * the app is open and no chat is opening. The plan phase holds no write
 * transaction, so a chat opened mid-warm never waits on it; warming only
 * publishes the in-memory read cache, never writes to IndexedDB. Warming
 * is acceleration only — the split commit is correct without it, and a
 * warm run never breaks the app when a conversation is mid-change.
 * Repeat calls are cheap: conversations whose cached proof already matches
 * the current head are skipped, and full passes are throttled. */
let warming=false,queued=false,lastWarmAt=0;
export function warmTimelineProjections(limit=3,options:{force?:boolean}={}):Promise<void>{
 if(warming){queued=true;return Promise.resolve();}
 if(!options.force&&Date.now()-lastWarmAt<5*60*1000)return Promise.resolve();
 warming=true;
 const pass=(async()=>{
  try{
   if(document.hidden)return;
   if(isChatOpening())await new Promise<void>(resolve=>onChatOpenIdle(resolve));
   const recent=await db.conversations.orderBy('updatedAt').reverse().limit(Math.max(1,limit)).toArray();
   let completed=true;
   for(const c of recent){
    if(document.hidden||isChatOpening()){completed=false;break;}
    if(!c.activeTimelineId)continue;
    try{
     const proof=cachedTimelineProjection(c.id);
     if(proof?.valid&&proof.projection?.timelineId===c.activeTimelineId&&proof.projection.head){
      const t=await db.timelines.get(c.activeTimelineId);
      if(t&&proof.projection.head===t.headNodeId)continue;
     }
     // shouldStop aborts the plan at its next checkpoint when the user
     // starts opening a chat: the warm pass must never keep scanning
     // pathNodes while the first screen is painting. The partial plan is
     // dropped (nothing is published) and the pass retries after the open
     // settles; warming is acceleration only, the split commit is correct
     // without it.
     const plan=await planTimelineProjection(c.id,'append',{shouldStop:isChatOpening});
     if(plan.cache?.kind==='verified')cacheVerifiedTimeline(c.id,plan.cache.nodes,plan.projection);
     else if(plan.cache?.kind==='reference')cacheReferenceProjection(c.id,plan.cache.nodes,plan.projection);
    }catch(e){if(isTimelinePlanCancelled(e)){completed=false;queued=true;break;}/* warming must never break the app */}
   }
   if(completed)lastWarmAt=Date.now();
  }finally{
   warming=false;
   if(queued){queued=false;void warmTimelineProjections(limit,options);}
  }
 })();
 return pass;
}
