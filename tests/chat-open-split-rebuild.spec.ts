import {test,expect,type Page} from '@playwright/test';
import {isolatedApp} from './backupBrowser';
import {seedPerformance} from './performanceFixture';

// The split: heavy projection work (full path walk, per-message fingerprints,
// legacy read) runs outside any write transaction; only the final persist
// shares one short write transaction that re-validates the path first.
async function installTxLog(page:Page){
 await page.evaluate(async()=>{
  const w=window as any;
  if(w.__txLogInstalled)return;
  w.__txLogInstalled=true;w.__txLog=[];
  const {db}=await import('/src/store.ts');
  const original=db.transaction.bind(db);
  (db as any).transaction=(mode:any,...args:any[])=>{
   const started=performance.now();
   const tables=Array.isArray(args[0])?args[0].map((t:any)=>t?.name??String(t)):[args[0]?.name??String(args[0])];
   const result=(original as any)(mode,...args);
   const record=(failed:boolean)=>{w.__txLog.push({mode,tables,durationMs:performance.now()-started,failed});};
   if(result&&typeof result.then==='function')result.then(()=>record(false),()=>record(true));
   else record(false);
   return result;
  };
 });
}

async function txLog(page:Page){
 return page.evaluate(()=> (window as any).__txLog as {mode:string;tables:string[];durationMs:number;failed:boolean}[]);
}

test('引用投影在事务外也能读：无调用方事务时用短原生读事务',async({page})=>{
 const id=await seedPerformance(page,200);
 const proof=await page.evaluate(async id=>{
  const {readReferenceProjection}=await import('/src/referenceProjection.ts');
  const {db}=await import('/src/store.ts');
  const t=await db.timelines.get('perf-timeline');
  const result=await readReferenceProjection(db,id,t!.headNodeId,new Set());
  return result?{nodes:result.nodes.length,storedCount:result.storedCount}:null;
 },id);
 expect(proof).toEqual({nodes:200,storedCount:200});
});

test('拆分提交：1 万条历史导入后台回复只开一次短写事务，并发读不被挡',async({page})=>{
 test.setTimeout(180000);
 const id=await seedPerformance(page,10001);
 await installTxLog(page);
 const result=await page.evaluate(async id=>{
  const w=window as any;
  const snapshot={ok:true as const,jobs:[{id:'job-1',conversation_id:id,client_message_id:'m10000',timeline_id:'perf-timeline',timeline_epoch:0,kind:'reply' as const,status:'completed' as const,error_code:null,updated_at:new Date().toISOString()}],replies:[{job_id:'job-1',message_id:'r1',conversation_id:id,body:'后台回来了',created_at:new Date().toISOString()}]};
  const {importBackgroundReplies}=await import('/src/backgroundReplyImport.ts');
  const task=importBackgroundReplies(id,async()=>snapshot);
  // The read starts while the import is still computing its plan outside
  // any write transaction: it must not queue behind a long write lock.
  const readStart=performance.now();
  const {readTimelineDisplayPage}=await import('/src/timelines.ts');
  const page1=await readTimelineDisplayPage(id,12);
  const readMs=performance.now()-readStart;
  const out=await task;
  const {db}=await import('/src/store.ts');
  const count=await db.messages.where('conversationId').equals(id).count();
  const t=await db.timelines.get('perf-timeline');
  const path=await (await import('/src/messagePath.ts')).activeMessages(id);
  return {imported:out.imported,count,readMs,readRows:page1.rows.length,
   head:t?.headNodeId,revision:t?.revision,lastMessage:path.at(-1)?.id};
 },id);
 expect(result.imported).toBe(1);
 expect(result.count).toBe(10002);
 expect(result.readRows).toBe(12);
 expect(result.lastMessage).toBe('r1');
 expect(result.revision).toBe(10002);
 // The old in-transaction rebuild held the write lock for the whole
 // fingerprint walk (seconds at this size); the split apply only persists.
 const log=await txLog(page);
 const rw=log.filter(e=>e.mode==='rw'&&e.tables.includes('pathNodes')&&!e.failed);
 expect(rw.length).toBeGreaterThanOrEqual(1);
 expect(Math.max(...rw.map(e=>e.durationMs))).toBeLessThan(1500);
 // The concurrent read interleaved with the plan instead of waiting for it.
 expect(result.readMs).toBeLessThan(2500);
 console.log('SPLIT_IMPORT',JSON.stringify({readMs:Math.round(result.readMs),maxRwMs:Math.round(Math.max(...rw.map(e=>e.durationMs))),rwCount:rw.length}));
});

test('短事务校验：计划期间路径变了就放弃，什么都不写',async({page})=>{
 await isolatedApp(page,'split-abort-'+crypto.randomUUID());
 const fixture=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  await db.characters.put({id:'abort-actor',name:'角色',persona:'固定设定'});
  const c=await (await import('/src/chatService.ts')).getConversation('abort-actor');
  await db.messages.add({id:'u1',conversationId:c.id,role:'user',content:'你好',createdAt:Date.now()-1000,archived:false});
  const t=await (await import('/src/timelines.ts')).getCurrentTimeline(c.id);
  return {id:c.id,timelineId:t.id,head:t.headNodeId,revision:t.revision};
 });
 const result=await page.evaluate(async f=>{
  const {db}=await import('/src/store.ts');
  const {planTimelineProjection,applyTimelineProjection,timelineTables,TIMELINE_PLAN_CHANGED}=await import('/src/timelines.ts');
  const plan=await planTimelineProjection(f.id,'append');
  const nodesBefore=await db.pathNodes.where('conversationId').equals(f.id).count();
  await db.messages.add({id:'intruder',conversationId:f.id,role:'user',content:'插队',createdAt:Date.now(),archived:false});
  let error='';
  try{await db.transaction('rw',timelineTables(),async()=>{await applyTimelineProjection(plan);});}catch(e){error=(e as Error).message;}
  const t=await db.timelines.get(f.timelineId);
  const nodesAfter=await db.pathNodes.where('conversationId').equals(f.id).count();
  return {error,expected:TIMELINE_PLAN_CHANGED,headSame:t?.headNodeId===f.head,revisionSame:t?.revision===f.revision,nodesSame:nodesAfter===nodesBefore};
 },fixture);
 expect(result.error).toBe(result.expected);
 expect(result.headSame).toBe(true);
 expect(result.revisionSame).toBe(true);
 expect(result.nodesSame).toBe(true);
});

test('预热：只读不写事务，缓存里出现完整路径',async({page})=>{
 const id=await seedPerformance(page,200);
 await installTxLog(page);
 const result=await page.evaluate(async id=>{
  const w=window as any;
  const {warmTimelineProjections}=await import('/src/timelinePrewarm.ts');
  const {cachedTimelinePrefix}=await import('/src/timelineReadCache.ts');
  await warmTimelineProjections(3,{force:true});
  const cached=cachedTimelinePrefix(id);
  const rw=(w.__txLog as any[]).filter(e=>e.mode==='rw').length;
  return {nodes:cached?.nodes.length,head:cached?.nodes.at(-1)?.id,rw};
 },id);
 expect(result.nodes).toBe(200);
 expect(result.head).toBe('n199');
 expect(result.rw).toBe(0);
});

test('预热：正在打开聊天时等门禁，解除后才跑',async({page})=>{
 const id=await seedPerformance(page,200);
 const result=await page.evaluate(async id=>{
  const {beginChatOpen}=await import('/src/chatOpenGate.ts');
  const {warmTimelineProjections}=await import('/src/timelinePrewarm.ts');
  const {cachedTimelinePrefix}=await import('/src/timelineReadCache.ts');
  const release=beginChatOpen();
  const warming=warmTimelineProjections(3,{force:true});
  await new Promise(r=>setTimeout(r,800));
  const before=cachedTimelinePrefix(id)?.nodes.length;
  release();
  await warming;
  const after=cachedTimelinePrefix(id)?.nodes.length;
  return {before,after};
 },id);
 expect(result.before).toBeUndefined();
 expect(result.after).toBe(200);
});

test('预热：打开聊天时正在跑的预热立刻停下，解除后补跑',async({page})=>{
 test.setTimeout(180000);
 const id=await seedPerformance(page,10000);
 const result=await page.evaluate(async id=>{
  const {beginChatOpen}=await import('/src/chatOpenGate.ts');
  const {warmTimelineProjections}=await import('/src/timelinePrewarm.ts');
  const {cachedTimelinePrefix}=await import('/src/timelineReadCache.ts');
  // A 10k-node warm takes seconds, so the gate below always lands mid-plan.
  const warming=warmTimelineProjections(3,{force:true});
  await new Promise(r=>setTimeout(r,100));
  const release=beginChatOpen();
  const abortStart=performance.now();
  // The aborted pass must end promptly instead of finishing the full walk
  // while the first screen paints; nothing may be published while the
  // gate is open. The queued re-run waits for the gate to drain.
  await warming;
  const abortMs=performance.now()-abortStart;
  const before=cachedTimelinePrefix(id)?.nodes.length;
  release();
  return {abortMs:Math.round(abortMs),before};
 },id);
 expect(result.before).toBeUndefined();
 expect(result.abortMs).toBeLessThan(5000);
 // Poll from inside one evaluate: the re-run pass repopulates the cache
 // after the gate drains (a few seconds for 10k nodes).
 const after=await page.evaluate(async id=>{
  const {cachedTimelinePrefix}=await import('/src/timelineReadCache.ts');
  const deadline=Date.now()+120000;
  while(Date.now()<deadline){
   const cached=cachedTimelinePrefix(id);
   if(cached?.nodes.length===10000)return {nodes:cached.nodes.length,head:cached.nodes.at(-1)?.id};
   await new Promise(r=>setTimeout(r,200));
  }
  const cached=cachedTimelinePrefix(id);
  return {nodes:cached?.nodes.length,head:cached?.nodes.at(-1)?.id};
 },id);
 expect(after.nodes).toBe(10000);
 expect(after.head).toBe('n9999');
});
