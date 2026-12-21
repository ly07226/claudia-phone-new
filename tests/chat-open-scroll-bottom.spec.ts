import {test,expect,type Page} from '@playwright/test';
import {seedPerformance} from './performanceFixture';

// Opening a chat paints in stages (cached prefix, newest 12, newest 36).
// The scroll-to-bottom intent must survive scroll events fired by those
// layout changes, but a real user gesture during/after open must win.

const distanceToBottom=(page:Page)=>page.locator('.chat-history').evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight);

async function openFromList(page:Page){
 await page.getByRole('button',{name:'聊天',exact:true}).click();
 await expect(page.locator('.chat-list-row')).toHaveCount(1);
 await page.locator('.chat-list-row').filter({hasText:'性能角色'}).click();
}

// While the staged open paints, force the history to the top and fire
// scroll events every frame, mimicking layout-induced scroll events (and,
// with gesture=true, a real touch/wheel gesture). Interference stops when
// the confirming 36-row read lands, i.e. right before the final paint.
async function installOpenInterference(page:Page,gesture:boolean){
 await page.evaluate(async gesture=>{
  const w=window as any;
  w.__interference={count:0,stopped:false};
  const {observeChatReadPerformance}=await import('/src/chatReadPerformance.ts');
  const stop=observeChatReadPerformance((sample:any)=>{
   if(sample.rows===36&&w.__interference.count>0){w.__interference.stopped=true;stop();}
  });
  const tick=()=>{
   if(w.__interference.stopped)return;
   const el=document.querySelector('.chat-history') as HTMLElement|null;
   if(el){
    if(gesture){
     el.dispatchEvent(new Event('touchmove',{bubbles:true}));
     el.dispatchEvent(new Event('wheel',{bubbles:true}));
    }
    el.scrollTop=0;
    el.dispatchEvent(new Event('scroll'));
    w.__interference.count++;
   }
   requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  setTimeout(()=>{w.__interference.stopped=true;},15000);
 },gesture);
}

test('打开聊天后停在最新消息处（底部）',async({page})=>{
 await seedPerformance(page,1000);
 await openFromList(page);
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m999');
 await expect(page.locator('.chat-bubble')).toHaveCount(36);
 await expect.poll(()=>distanceToBottom(page)).toBeLessThan(64);
 const lastVisible=await page.evaluate(()=>{
  const history=document.querySelector('.chat-history')!;
  const bubble=document.querySelector('[data-message-id="m999"]')!;
  const hr=history.getBoundingClientRect(),br=bubble.getBoundingClientRect();
  return br.bottom>hr.top&&br.top<hr.bottom;
 });
 expect(lastVisible).toBe(true);
});

test('打开过程中滚动事件干扰仍停在底部',async({page})=>{
 // Exactly one display page: no older-page prefetch noise, and the
 // confirming read still emits the 36-row sample that stops interference.
 await seedPerformance(page,36);
 await page.getByRole('button',{name:'聊天',exact:true}).click();
 await expect(page.locator('.chat-list-row')).toHaveCount(1);
 await installOpenInterference(page,false);
 await page.locator('.chat-list-row').filter({hasText:'性能角色'}).click();
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m35');
 await expect(page.locator('.chat-bubble')).toHaveCount(36);
 await page.waitForTimeout(300);
 // Interference must actually have fired, or this test proves nothing.
 expect(await page.evaluate(()=>(window as any).__interference.count)).toBeGreaterThan(0);
 await expect.poll(()=>distanceToBottom(page)).toBeLessThan(64);
});

test('打开过程中用户手势上滑后不被拽回底部',async({page})=>{
 await seedPerformance(page,36);
 await page.getByRole('button',{name:'聊天',exact:true}).click();
 await expect(page.locator('.chat-list-row')).toHaveCount(1);
 await installOpenInterference(page,true);
 await page.locator('.chat-list-row').filter({hasText:'性能角色'}).click();
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m35');
 await expect(page.locator('.chat-bubble')).toHaveCount(36);
 await page.waitForTimeout(300);
 expect(await page.evaluate(()=>(window as any).__interference.count)).toBeGreaterThan(0);
 expect(await distanceToBottom(page)).toBeGreaterThan(200);
});

test('打开停稳后上滑阅读，新消息到达不拽回底部',async({page})=>{
 const id=await seedPerformance(page,1000);
 await openFromList(page);
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m999');
 await expect.poll(()=>distanceToBottom(page)).toBeLessThan(64);
 const history=page.locator('.chat-history');
 await history.dispatchEvent('wheel',{deltaY:-120});
 await history.evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});
 await page.waitForTimeout(300);
 expect(await distanceToBottom(page)).toBeGreaterThan(200);
 await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts');
  const {ensureTimelineInTransaction,commitTimelineProjection,timelineTables}=await import('/src/timelines.ts');
  await db.transaction('rw',timelineTables(),async()=>{
   await ensureTimelineInTransaction(id);
   await db.messages.add({id:'burst-after-open',conversationId:id,role:'assistant' as const,content:'刚到的新消息',createdAt:Date.now()});
   await commitTimelineProjection(id,'append');
  });
 },id);
 await page.waitForTimeout(500);
 expect(await distanceToBottom(page)).toBeGreaterThan(200);
});
