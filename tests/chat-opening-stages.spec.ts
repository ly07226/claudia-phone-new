import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
for(const count of [1000,5000,10000])for(const format of ['timeline','legacy','legacy-ties'] as const)test(`首屏实际链路 ${format} ${count}`,async({page},info)=>{
 test.setTimeout(180000);
 await page.addInitScript(()=>{
  (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,renderers:new Map(),inject:()=>1,onCommitFiberRoot:(_id:any,root:any)=>{const p=(window as any).__opening;if(p?.started)p.reactDurations.push(root.current.actualDuration??0);},onCommitFiberUnmount:()=>{}};
 });
 const id=await seedPerformance(page,count);
 if(format!=='timeline')await page.evaluate(async({id,ties})=>{const {db}=await import('/src/store.ts');await db.transaction('rw',[db.conversations,db.timelines,db.pathNodes,db.messages],async()=>{await db.conversations.update(id,{activeTimelineId:undefined,timelineEpoch:undefined});await db.pathNodes.where('conversationId').equals(id).delete();await db.timelines.where('conversationId').equals(id).delete();if(ties)await db.messages.where('conversationId').equals(id).modify({createdAt:1000});});},{id,ties:format==='legacy-ties'});
 await page.reload();await page.waitForFunction(async()=>{const {usePhone}=await import('/src/store.ts'),{useSpaces}=await import('/src/spaces.ts');return usePhone.getState().ready&&useSpaces.getState().booted&&!useSpaces.getState().transitioning;});
 await page.getByRole('button',{name:'聊天',exact:true}).click();await expect(page.locator('.chat-list-row')).toHaveCount(1);
 await page.evaluate(async()=>{
  const p:any={started:0,shellMs:null,messagesMs:null,reads:[],reactDurations:[],timeline:[]};(window as any).__opening=p;
  const observe=(proto:any,method:string)=>{const old=proto[method];if(typeof old!=='function')return;proto[method]=function(...args:any[]){const active=!!p.started&&!p.finished,at=performance.now(),request=old.apply(this,args);if(active){const row={store:this.objectStore?.name??this.name,method,firstMs:null as number|null,lastMs:0,events:0,rows:0};p.reads.push(row);request.addEventListener('success',()=>{if(p.finished)return;const value=request.result;row.rows+=Array.isArray(value)?value.length:value===undefined||value===null?0:1;const elapsed=performance.now()-at;row.firstMs??=elapsed;row.lastMs=elapsed;row.events++;});}return request;};};
  for(const proto of [IDBObjectStore.prototype,IDBIndex.prototype])for(const method of ['get','getAll','getAllKeys','openCursor','openKeyCursor','count'])observe(proto,method);
  (await import('/src/chatReadPerformance.ts')).observeChatReadPerformance(sample=>{if(p.started)p.timeline.push(sample);});
  document.addEventListener('pointerdown',e=>{if((e.target as Element).closest('.chat-list-row'))p.started=performance.now();},{capture:true});
  const observer=new MutationObserver(()=>{if(!p.started)return;const elapsed=performance.now()-p.started;if(document.querySelector('.chat-history'))p.shellMs??=elapsed;if(document.querySelector('.chat-bubble[data-message-id]')){p.messagesMs??=elapsed;p.finished=true;}});observer.observe(document.body,{subtree:true,childList:true});
 });
 const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');const beforeCPU=await cdp.send('Performance.getMetrics');
 await page.locator('.chat-list-row').click();await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id',format==='legacy-ties'?'m'+Array.from({length:count},(_,i)=>i).map(String).sort((a,b)=>('m'+a)<('m'+b)?-1:('m'+a)>('m'+b)?1:0).at(-1):'m'+(count-1));
 const afterCPU=await cdp.send('Performance.getMetrics');const cpuKeys=['TaskDuration','ScriptDuration','LayoutDuration','RecalcStyleDuration'];const mainThread=Object.fromEntries(cpuKeys.map(key=>[key+'Ms',1000*((afterCPU.metrics.find(m=>m.name===key)?.value??0)-(beforeCPU.metrics.find(m=>m.name===key)?.value??0))]));await cdp.detach();
 const metrics=await page.evaluate(()=>{const p=(window as any).__opening;return {...p,reactRenderMs:p.reactDurations.reduce((a:number,b:number)=>a+b,0),readCalls:p.reads.length,cursorEvents:p.reads.reduce((a:number,b:any)=>a+b.events,0)};});
 console.log('OPENING_STAGES',JSON.stringify({count,format,...metrics,mainThread}));await info.attach('opening-stages',{body:JSON.stringify({count,format,...metrics,mainThread}),contentType:'application/json'});
 expect(metrics.reads.filter((r:any)=>r.store==='pathNodes').reduce((sum:number,r:any)=>sum+r.rows,0)).toBeLessThanOrEqual(100);expect(metrics.shellMs).not.toBeNull();expect(metrics.messagesMs).not.toBeNull();expect(metrics.timeline.some((s:any)=>s.rows===36)).toBe(true);expect(await page.locator('.chat-message-row').count()).toBeLessThanOrEqual(60);
});
test('点列表项先画聊天壳、再补消息：壳里有角色名，历史读在壳之后才开始',async({page})=>{
 test.setTimeout(180000);
 const id=await seedPerformance(page,5000);
 await page.reload();await page.waitForFunction(async()=>{const {usePhone}=await import('/src/store.ts'),{useSpaces}=await import('/src/spaces.ts');return usePhone.getState().ready&&useSpaces.getState().booted&&!useSpaces.getState().transitioning;});
 await page.getByRole('button',{name:'聊天',exact:true}).click();await expect(page.locator('.chat-list-row')).toHaveCount(1);
 await page.evaluate(async()=>{
  const p:any={started:0,shellMs:null,messagesMs:null,reads:[]};(window as any).__opening=p;
  const observe=(proto:any,method:string)=>{const old=proto[method];if(typeof old!=='function')return;proto[method]=function(...args:any[]){const active=!!p.started&&!p.finished,at=performance.now(),request=old.apply(this,args);if(active){const row={store:this.objectStore?.name??this.name,method,at,firstMs:null as number|null,lastMs:0,events:0,rows:0};p.reads.push(row);request.addEventListener('success',()=>{if(p.finished)return;const value=request.result;row.rows+=Array.isArray(value)?value.length:value===undefined||value===null?0:1;const elapsed=performance.now()-at;row.firstMs??=elapsed;row.lastMs=elapsed;row.events++;});}return request;};};
  for(const proto of [IDBObjectStore.prototype,IDBIndex.prototype])for(const method of ['get','getAll','getAllKeys','openCursor','openKeyCursor','count'])observe(proto,method);
  document.addEventListener('pointerdown',e=>{if((e.target as Element).closest('.chat-list-row'))p.started=performance.now();},{capture:true});
  const observer=new MutationObserver(()=>{if(!p.started)return;const elapsed=performance.now()-p.started;if(document.querySelector('.chat-history'))p.shellMs??=elapsed;if(document.querySelector('.chat-bubble[data-message-id]')){p.messagesMs??=elapsed;p.finished=true;}});observer.observe(document.body,{subtree:true,childList:true});
 });
 await page.locator('.chat-list-row').click();
 // The shell (nav with the character name) must appear before any bubble,
 // and no IndexedDB read for the open may have started before the shell.
 await expect(page.locator('.chat-nav-title')).toHaveText('性能角色');
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m4999');
 const metrics=await page.evaluate(()=>{const p=(window as any).__opening;return {...p};});
 console.log('OPENING_SHELL_FIRST',JSON.stringify({shellMs:metrics.shellMs,messagesMs:metrics.messagesMs,readCalls:metrics.reads.length,preShell:metrics.reads.filter((r:any)=>r.at<metrics.started+metrics.shellMs).map((r:any)=>r.store+':'+r.method)}));
 expect(metrics.shellMs).not.toBeNull();
 expect(metrics.messagesMs).not.toBeNull();
 expect(metrics.shellMs).toBeLessThan(metrics.messagesMs);
 const shellAt=metrics.started+metrics.shellMs;
 // The shell must paint before any history-store read starts: the tap used
 // to wait for the character/conversation lookups and the history read to
 // be issued before anything painted. (The lookups themselves are cheap
 // indexed reads; the history read plus background contention is what
 // froze the list for seconds on device.)
 const historyStores=new Set(['pathNodes','messages','timelines','messageVariants','chatBodies']);
 expect(metrics.reads.filter((r:any)=>historyStores.has(r.store)&&r.at<shellAt)).toEqual([]);
 expect(await page.locator('.chat-message-row').count()).toBeLessThanOrEqual(60);
});
test('旧版同时间消息的分页顺序必须与真实生成路径一致',async({page})=>{
 const id=await seedPerformance(page,40);
 const result=await page.evaluate(async id=>{const {db}=await import('/src/store.ts');await db.conversations.update(id,{activeTimelineId:undefined});const rows=await db.messages.where('conversationId').equals(id).toArray();await db.messages.bulkPut(rows.map((m,i)=>({...m,id:['A','a','Z','z','É','é'][i%6]+i,createdAt:1000})));await db.messages.bulkDelete(rows.map(m=>m.id));const {legacyActiveMessages}=await import('/src/legacyMessagePath.ts'),{readTimelineDisplayPage}=await import('/src/timelines.ts');const expected=await legacyActiveMessages(id),actual=[];let cursor:string|undefined;do{const page=await readTimelineDisplayPage(id,7,cursor);actual.unshift(...page.rows);cursor=page.nextCursor;}while(cursor);return {expected:expected.map(m=>m.id),actual:actual.map(m=>m.id)};},id);
 expect(result.actual).toEqual(result.expected);
});
