import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';

/** Probe installed before the tap: records when the real chat view, the
 * first bubble and the full 36-bubble page paint, and whether any "opening"
 * notice or loading line ever appears. There is no blank shell any more:
 * the first paint must already be the normal chat interface. */
async function installOpeningProbe(page:any){
 await page.evaluate(async()=>{
  const p:any={started:0,viewMs:null,firstBubbleMs:null,fullMs:null,sawOpeningText:false,sawLoadingStatus:false};(window as any).__opening=p;
  document.addEventListener('pointerdown',e=>{if((e.target as Element).closest('.chat-list-row'))p.started=performance.now();},{capture:true});
  const observer=new MutationObserver(()=>{if(!p.started)return;const elapsed=performance.now()-p.started;if(document.body.textContent?.includes('正在打开'))p.sawOpeningText=true;if(document.querySelector('.chat-loading-status'))p.sawLoadingStatus=true;if(document.querySelector('.chat-history'))p.viewMs??=elapsed;const bubbles=document.querySelectorAll('.chat-bubble[data-message-id]');if(bubbles.length){p.firstBubbleMs??=elapsed;if(bubbles.length>=36)p.fullMs??=elapsed;}});observer.observe(document.body,{subtree:true,childList:true});
 });
}
async function waitReady(page:any){
 await page.waitForFunction(async()=>{const {usePhone}=await import('/src/store.ts'),{useSpaces}=await import('/src/spaces.ts');return usePhone.getState().ready&&useSpaces.getState().booted&&!useSpaces.getState().transitioning;});
}

for(const count of [5000,10000])test(`点进聊天立刻看到消息 ${count}`,async({page},info)=>{
 test.setTimeout(180000);
 await seedPerformance(page,count);
 await page.reload();await waitReady(page);
 await page.getByRole('button',{name:'聊天',exact:true}).click();await expect(page.locator('.chat-list-row')).toHaveCount(1);
 await installOpeningProbe(page);
 await page.locator('.chat-list-row').click();
 await expect(page.locator('.chat-bubble')).toHaveCount(36);
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m'+(count-1));
 const metrics=await page.evaluate(()=>{const p=(window as any).__opening;return {...p};});
 console.log('OPENING_INSTANT_TIMING',JSON.stringify({count,...metrics}));await info.attach('opening-instant-timing',{body:JSON.stringify({count,...metrics}),contentType:'application/json'});
 expect(metrics.sawOpeningText).toBe(false);
 expect(metrics.sawLoadingStatus).toBe(false);
 expect(metrics.viewMs).not.toBeNull();
 expect(metrics.firstBubbleMs).not.toBeNull();
 expect(metrics.fullMs).not.toBeNull();
 // First bubbles must appear well before the full page: the staged 12-row
 // read exists precisely so the user sees messages instead of an empty view.
 expect(metrics.firstBubbleMs).toBeLessThan(metrics.fullMs);
});

test('好友申请检查进行中时点进聊天不受阻',async({page},info)=>{
 test.setTimeout(240000);
 await seedPerformance(page,5000);
 // A second character eligible for reapplication, with a long timeline:
 // before the fix, the friend check held one read-write transaction across
 // the six timeline tables for the whole full-path scan, and a chat open
 // tapped mid-scan queued its history read behind it.
 await page.evaluate(async()=>{
  const {db,usePhone}=await import('/src/store.ts');
  const {getConversation}=await import('/src/chatService.ts');
  const {messageFingerprint}=await import('/src/timelines.ts');
  await db.characters.put({id:'reapply-actor',name:'复申角色',persona:'固定设定',dailyFriendship:{status:'deleted',deletion:{id:'del-1',at:Date.now()-25*60*60*1000,by:'user'}}});
  const c=await getConversation('reapply-actor');
  const count=5000;
  const messages=Array.from({length:count},(_,i)=>({id:'r'+i,conversationId:c.id,role:(i%2?'assistant':'user') as 'user'|'assistant',content:i%2?'复申历史长消息，仅供性能测试。'.repeat(50):'消息 '+i,createdAt:1000+i,archived:false}));
  const nodes:any[]=[];
  for(let start=0;start<count;start+=64){const slice=messages.slice(start,start+64);const fingerprints=await Promise.all(slice.map(messageFingerprint));slice.forEach((m,i)=>nodes.push({id:'rn'+(start+i),conversationId:c.id,parentNodeId:start+i?'rn'+(start+i-1):'',messageId:m.id,role:m.role,message:m,fingerprint:fingerprints[i],createdAt:m.createdAt}));}
  await db.transaction('rw',[db.messages,db.pathNodes,db.timelines,db.conversations],async()=>{await db.messages.bulkPut(messages);await db.pathNodes.bulkPut(nodes);await db.timelines.put({id:'reapply-timeline',conversationId:c.id,characterId:c.characterId,spaceId:'daily',epoch:0,headNodeId:'rn'+(count-1),revision:count,createdAt:1,status:'live',reason:'legacy-root'});await db.conversations.update(c.id,{activeTimelineId:'reapply-timeline',timelineEpoch:0});});
  await usePhone.getState().reload();
 });
 await page.reload();await waitReady(page);
 await page.getByRole('button',{name:'聊天',exact:true}).click();
 // Only the perf character has a list row; the deleted one is not a friend
 // until the check turns it into a pending application.
 await expect(page.locator('.chat-list-row')).toHaveCount(1);
 await installOpeningProbe(page);
 // Tap as soon as the row is there: the friend check started on list mount
 // and its full-path scan of the 5000-node history is still running.
 const checkPendingAtTap=await page.locator('.friend-requests-entry').count()===0;
 await page.locator('.chat-list-row',{hasText:'性能角色'}).click();
 await expect(page.locator('.chat-bubble')).toHaveCount(36);
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m4999');
 const metrics=await page.evaluate(()=>{const p=(window as any).__opening;return {...p};});
 console.log('OPENING_FRIEND_CHECK',JSON.stringify({checkPendingAtTap,...metrics}));await info.attach('opening-friend-check',{body:JSON.stringify({checkPendingAtTap,...metrics}),contentType:'application/json'});
 expect(metrics.sawOpeningText).toBe(false);
 expect(metrics.sawLoadingStatus).toBe(false);
 expect(metrics.firstBubbleMs).not.toBeNull();
 expect(metrics.fullMs).not.toBeNull();
 expect(metrics.firstBubbleMs).toBeLessThan(metrics.fullMs);
});
