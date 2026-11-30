import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
for(const count of [1000,5000,10000])test(`冷保存原生数据库阶段 ${count}`,async({page},info)=>{
 test.setTimeout(120000);const id=await seedPerformance(page,count);
 await page.evaluate(async id=>{
  const {db,usePhone}=await import('/src/store.ts'),{messageFingerprint}=await import('/src/timelines.ts');usePhone.getState().set({activeApp:'聊天'});
  const messages=await db.messages.where('conversationId').equals(id).sortBy('createdAt');
  for(let offset=0;offset<messages.length;offset+=64){const batch=messages.slice(offset,offset+64).map(m=>({...m,content:m.id+' 保存长聊天中的原始经历和因果关系。'.repeat(64),...(m.role==='assistant'?{activeVariantId:'v'+m.id}:{})})),hashes=await Promise.all(batch.map(messageFingerprint));await db.transaction('rw',db.messages,db.messageVariants,db.pathNodes,async()=>{await db.messages.bulkPut(batch);await db.messageVariants.bulkPut(batch.filter(m=>m.role==='assistant').map(m=>({id:m.activeVariantId!,messageId:m.id,conversationId:id,content:m.content,source:'generated' as const,createdAt:m.createdAt}))); const nodes=await db.pathNodes.bulkGet(batch.map((_,n)=>'n'+(offset+n)));await db.pathNodes.bulkPut(nodes.map((node,n)=>({...node!,message:batch[n],variantId:batch[n].activeVariantId,fingerprint:hashes[n]})));});}
 },id);
 const data=await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts'),{queueUserMessage}=await import('/src/chatService.ts');
  const started=performance.now(),groups=new Map<string,{calls:number;events:number;firstAt:number;lastAt:number;requestMs:number}>(),restore:(()=>void)[]=[];
  const wrap=(prototype:any,method:string)=>{const original=prototype[method];prototype[method]=function(...args:any[]){const key=(this.objectStore?.name??this.name)+':'+(this.objectStore?this.name+':':'')+method,g=groups.get(key)??{calls:0,events:0,firstAt:Infinity,lastAt:0,requestMs:0};groups.set(key,g);g.calls++;const at=performance.now(),request=original.apply(this,args);request.addEventListener('success',()=>{const now=performance.now();g.events++;g.firstAt=Math.min(g.firstAt,now-started);g.lastAt=Math.max(g.lastAt,now-started);if(g.events===1||!method.includes('Cursor'))g.requestMs+=now-at;});return request;};restore.push(()=>{prototype[method]=original;});};
  for(const method of ['openCursor','openKeyCursor','getAll','getAllKeys','count'])wrap(IDBIndex.prototype,method);
  const bodies=db.pathNodes.bulkGet.bind(db.pathNodes);let bodyMs=0,bodyRows=0;db.pathNodes.bulkGet=(async(keys:any[])=>{const now=performance.now();const result=await bodies(keys);bodyMs+=performance.now()-now;bodyRows+=keys.length;return result;}) as any;
  const variants=db.messageVariants.bulkGet.bind(db.messageVariants);let variantMs=0,variantRows=0;db.messageVariants.bulkGet=(async(keys:any[])=>{const now=performance.now();const result=await variants(keys);variantMs+=performance.now()-now;variantRows+=keys.length;return result;}) as any;
  try{await queueUserMessage(id,'阶段测量保存');const result={variantMs,variantRows,totalMs:performance.now()-started,bodyMs,bodyRows,groups:structuredClone(Object.fromEntries(groups))};const history=await(await import('/src/messagePath.ts')).activeMessages(id);return {...result,stored:await db.messages.where('conversationId').equals(id).count(),historyCount:history.length,originalsIntact:history.slice(0,-1).every(m=>m.content===m.id+' 保存长聊天中的原始经历和因果关系。'.repeat(64))};}
  finally{db.pathNodes.bulkGet=bodies;db.messageVariants.bulkGet=variants;for(const fn of restore)fn();}
 },id);
 const result={count,...data};console.log('COLD_APPEND_STAGES',JSON.stringify(result));await info.attach('cold-append-stages',{body:JSON.stringify(result),contentType:'application/json'});expect(data.stored).toBe(count+1);expect(data.bodyRows).toBe(0);expect(data.variantRows).toBe(0);expect(data.historyCount).toBe(count+1);expect(data.originalsIntact).toBe(true);
});
