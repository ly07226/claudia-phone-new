import {test,expect,type Page} from '@playwright/test';

/**
 * 重复存储审计：用同一份 1000 轮测试数据，算出同一条消息正文在库里到底存了几份、
 * 每张表占多大、备份 ZIP 多大。只测量、不改数据；数字供修复前后对照用。
 */
async function seed(page:Page){
 await page.goto('/');
 await expect(page.locator('.desktop')).toBeVisible();
 await page.waitForFunction(async()=>{
  const {usePhone}=await import('/src/store.ts');
  const {useSpaces}=await import('/src/spaces.ts');
  return usePhone.getState().ready&&useSpaces.getState().booted&&!useSpaces.getState().transitioning;
 });
}

test.setTimeout(600000);
test('1000 轮消息重复存储审计：每份拷贝、每张表字节、ZIP 大小',async({page})=>{
 await seed(page);
 const started=Date.now();
 const phase=(label:string)=>console.log(`AUDIT-PHASE ${label} ${((Date.now()-started)/1000).toFixed(1)}s`);
 // 第 1 段：造数 + 测量（v3/v4 审计、原始体积、快照/检查点体积）
 const r1=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  const {getConversation}=await import('/src/chatService.ts');
  const {commitTimelineProjection}=await import('/src/timelines.ts');
  const {snapshotPath}=await import('/src/messageOperations.ts');
  const {buildSummaryInputsCooperative}=await import('/src/memorySummaryChunks.ts');
  const {summaryPrompt}=await import('/src/memorySummaryFormat.ts');
  const ROUNDS=1000;
  // 用确定性伪随机词表生成贴近真实聊天的多变文本（避免重复短语让 DEFLATE 失真）。
  const vocab='春夏秋冬风雨雷电山川河流花草树木星月云雾晨昏昼夜喜怒哀乐爱恨情仇悲欢离合思念牵挂等待相遇分别重逢拥抱亲吻低语轻笑泪水微笑眼神心跳呼吸拥抱依靠肩膀手掌指尖发梢衣角裙摆灯火烛光月光阳光雨滴雪花落叶飞花清风明月流水高山深谷幽林小径庭院楼阁窗台门扉街道巷子市集茶馆酒楼书房琴棋书画诗酒花茶琴瑟和鸣岁月静好人间烟火柴米油盐家长里短喜怒无常阴晴圆缺潮起潮落花开花落云卷云舒天长地久海枯石烂心有灵犀一点通山重水复疑无路柳暗花明又一村'.split('');
  const rnd=(seed:number)=>()=>{seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};
  const variedText=(i:number,chars:number)=>{const r=rnd(i*2654435761);let s='';while(s.length<chars)s+=vocab[Math.floor(r()*vocab.length)];return s.slice(0,chars);};
  const userText=(i:number)=>`第${i}轮用户消息 `+variedText(i,110);
  const aiText=(i:number)=>`第${i}轮角色回复 `+variedText(i+100000,380);
  await db.characters.put({id:'audit-char',name:'审计角色',persona:'审计设定'});
  const c=await getConversation('audit-char');
  const userIds:string[]=[],aiIds:string[]=[];
  const messages:any[]=[],variants:any[]=[];
  for(let i=1;i<=ROUNDS;i++){
   const u='u-'+i,a='a-'+i,v='v-'+i;
   userIds.push(u);aiIds.push(a);
   messages.push({id:u,conversationId:c.id,role:'user',content:userText(i),createdAt:i*2-1});
   messages.push({id:a,conversationId:c.id,role:'assistant',content:aiText(i),activeVariantId:v,createdAt:i*2});
   variants.push({id:v,messageId:a,conversationId:c.id,content:aiText(i),source:'generated',createdAt:i*2});
  }
  for(let off=0;off<messages.length;off+=500)await db.messages.bulkPut(messages.slice(off,off+500));
  for(let off=0;off<variants.length;off+=500)await db.messageVariants.bulkPut(variants.slice(off,off+500));
  await commitTimelineProjection(c.id,'append');
  // 10 条修订（每次编辑都留一条带全文的 revision 行）
  const revisions:any[]=[];
  for(let i=1;i<=10;i++)revisions.push({id:'r-'+i,messageId:aiIds[i*100-1],conversationId:c.id,variantId:'v-'+(i*100),content:aiText(i*100)+'（修订前）',createdAt:i});
  await db.messageRevisions.bulkPut(revisions);
  // 3 个旧格式内联快照：分别在 100 / 200 / 300 轮时拍下整段会话（1–100、1–200、1–300 重叠窗口）
  const snap=(n:number,rounds:number)=>{
   const ms=messages.slice(0,rounds*2),vs=variants.slice(0,rounds);
   return {id:'snap-legacy-'+n,conversationId:c.id,reason:'edit' as const,createdAt:n,messages:structuredClone(ms),variants:structuredClone(vs)};
  };
  await db.conversationSnapshots.bulkPut([snap(1,100),snap(2,200),snap(3,300)]);
  await snapshotPath(c.id,'edit'); // 新格式 v3 引用快照：不含内联正文
  // 记忆总结：10 张收据，各覆盖互不重叠的 100 轮；一份进行中的检查点 + 一份归档检查点（含全文 inputs）
  const scope={mode:'daily' as const,spaceId:'daily' as const,conversationId:c.id,characterId:'audit-char'};
  const freshConv2=await db.conversations.get(c.id);
  const timeline=await db.timelines.get(freshConv2!.activeTimelineId!);
  const {nodesForHead}=await import('/src/timelines.ts');
  const pathNodes=await nodesForHead(c.id,timeline!.headNodeId);
  const nodeOf=new Map(pathNodes.map(n=>[n.messageId,n.id]));
  const headNodeId=pathNodes.at(-1)!.id;
  const fp='s3:'+'a'.repeat(64);
  const receipts:any[]=[];
  for(let g=0;g<10;g++){
   const turns:any[]=[];
   for(let i=g*100+1;i<=(g+1)*100;i++)turns.push({userIds:['u-'+i],assistantId:'a-'+i});
   receipts.push({id:'receipt-'+g,revision:g+1,scope:structuredClone(scope),epoch:0,timelineId:timeline!.id,throughNodeId:nodeOf.get('a-'+((g+1)*100)),turns,sourceFingerprint:fp,shortSummary:`第${g*100+1}–${(g+1)*100}轮摘要 `+'摘要文本'.repeat(20),createdAt:g,added:5,duplicates:1});
  }
  const groupTurns:any[]=[];
  for(let i=1;i<=40;i++)groupTurns.push({messages:[{role:'user',content:userText(i),images:0},{role:'assistant',content:aiText(i),images:0}]});
  const inputs=await buildSummaryInputsCooperative(groupTurns,summaryPrompt,6000);
  const checkpoint={planVersion:2 as const,attempts:inputs.map(()=>0),recoveries:0,scope:structuredClone(scope),timelineId:timeline!.id,throughNodeId:nodeOf.get('a-40'),turns:groupTurns.map((_,i)=>({userIds:['u-'+(i+1)],assistantId:'a-'+(i+1)})),inputs,completed:inputs.map(()=>({facts:[{type:'fact',content:'审计事实'}],candidates:1,accepted:1,rejected:0,reasons:{}}))};
  const archiveInputs=await buildSummaryInputsCooperative(groupTurns.slice(0,20),summaryPrompt,6000);
  const archive={...checkpoint,throughNodeId:nodeOf.get('a-20'),inputs:archiveInputs,attempts:archiveInputs.map(()=>0),completed:archiveInputs.map(()=>({facts:[{type:'fact',content:'审计事实'}],candidates:1,accepted:1,rejected:0,reasons:{}}))};
  await db.conversations.update(c.id,{memorySummary:{version:1,enabled:true,interval:100,revision:10,receipts,checkpoint,checkpointArchive:[archive],job:{id:'receipt-9',scope:structuredClone(scope),epoch:0,timelineId:timeline!.id,snapshotHeadId:headNodeId,throughNodeId:nodeOf.get('a-1000'),status:'succeeded',startedAt:1,leaseUntil:2,finishedAt:3,added:5,duplicates:1}}});
  // 二级日摘要：一份已完成 + 一份进行中检查点（含当天的全文 pieces）
  const dayPieces=messages.slice(0,100).map(m=>`[${m.role==='user'?'用户':'角色'}] ${m.content}`);
  await db.conversations.update(c.id,{dailyDigests:[{id:'digest-1',scope:structuredClone(scope),startDay:'2026-12-01',endDay:'2026-12-02',text:'当日摘要 '+'摘要文本'.repeat(50),createdAt:1,sourceMessageIds:messages.slice(0,100).map(m=>m.id),sourceFingerprint:fp}],dailyDigestCheckpoint:{scope:structuredClone(scope),startDay:'2026-12-02',endDay:'2026-12-03',sourceSignature:'sig',pieces:dayPieces,completed:[],updatedAt:1}});
  // 图片：两张完全相同的 PNG（可去重）+ 一张 300KB 随机字节老图（真实照片不可压缩）
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const randomBytes=new Uint8Array(225000);
  for(let off=0;off<randomBytes.length;off+=65536)crypto.getRandomValues(randomBytes.subarray(off,Math.min(randomBytes.length,off+65536)));
  let bin='';for(let i=0;i<randomBytes.length;i+=8192)bin+=String.fromCharCode(...randomBytes.subarray(i,i+8192));
  const big='data:image/jpeg;base64,'+btoa(bin);
  await db.assets.bulkPut([
   {id:'asset-dup-1',type:'avatar',data:png,createdAt:1},
   {id:'asset-dup-2',type:'avatar',data:png,createdAt:2},
   {id:'asset-big',type:'chat-image',data:big,createdAt:3},
  ]);
  await db.stickerImages.bulkPut([{id:'sticker-1',data:png},{id:'sticker-2',data:png}]);
  await db.stickerMeta.bulkPut([{id:'sticker-1',group:'g',lastUsed:1},{id:'sticker-2',group:'g',lastUsed:2}]);

  // ---- 测量 ----
  const {auditBackupDataSize}=await import('/src/backupService.ts');
  const audit=await auditBackupDataSize(db);
  const auditV4=await auditBackupDataSize(db,undefined,4);
  const messageTables=['messages','messageVariants','messageRevisions','pathNodes','conversationSnapshots','conversations'];
  const sumTables=(a:{tables:{table:string;bytes:number}[]},tables:string[])=>a.tables.filter(t=>tables.includes(t.table)).reduce((n,t)=>n+t.bytes,0);
  const messageBytesV3=sumTables(audit,messageTables);
  const messageBytesV4=sumTables(auditV4,messageTables);
  const marker=aiText(500);
  const perTable:Record<string,{rows:number;markerCopies:number;jsonBytes:number}>={};
  let totalMarkerCopies=0,totalJsonBytes=0;
  for(const t of db.tables){
   const rows=await t.toArray();
   const json=JSON.stringify(rows);
   const copies=json.split(marker).length-1;
   perTable[t.name]={rows:rows.length,markerCopies:copies,jsonBytes:new TextEncoder().encode(json).length};
   totalMarkerCopies+=copies;totalJsonBytes+=new TextEncoder().encode(json).length;
  }
  // 原始存储体积：绕开正文 hydration，直接读 IndexedDB 里的原始行（引用形态），
  // 用来区分“库里真实占多少”和“备份序列化时膨胀成多少”。
  const rawBytesByTable:Record<string,number>={};
  {
   const native=db.backendDB();
   for(const t of db.tables){
    const rows=await new Promise<any[]>((resolve,reject)=>{
     const tx=native.transaction(t.name,'readonly'),out:any[]=[];
     tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??new Error('raw read aborted'));
     tx.oncomplete=()=>resolve(out);
     const req=tx.objectStore(t.name).openCursor();
     req.onerror=()=>tx.abort();
     req.onsuccess=()=>{const cur=req.result;if(!cur)return;out.push(cur.value);cur.continue();};
    });
    rawBytesByTable[t.name]=new TextEncoder().encode(JSON.stringify(rows)).length;
   }
  }
  const conv=await db.conversations.get(c.id);
  const receiptTurns=(conv!.memorySummary!.receipts as any[]).flatMap(r=>r.turns.map((t:any)=>t.assistantId));
  const receiptOverlap=receiptTurns.length-new Set(receiptTurns).size;
  const receiptRanges=(conv!.memorySummary!.receipts as any[]).map(r=>[r.turns[0].assistantId,r.turns.at(-1).assistantId]);
  // 旧快照窗口是否嵌套重叠
  const snaps=await db.conversationSnapshots.toArray();
  const legacySnaps=snaps.filter(s=>s.messages.length>0);
  const legacyInlineBytes=legacySnaps.reduce((n,s)=>n+new TextEncoder().encode(JSON.stringify(s.messages)).length+new TextEncoder().encode(JSON.stringify(s.variants)).length,0);
  const legacyWindows=legacySnaps.map(s=>({id:s.id,messages:s.messages.length,variants:s.variants.length}));
  const nested=legacySnaps.length>=2&&legacySnaps.every((s,i)=>i===0||legacySnaps[0].messages.every((m:any)=>s.messages.some((x:any)=>x.id===m.id)));
  // 唯一正文体积（去重后的理论下限）
  const uniqueBodyBytes=[...Array.from({length:ROUNDS},(_,i)=>userText(i+1)),...Array.from({length:ROUNDS},(_,i)=>aiText(i+1))].reduce((n,s)=>n+new TextEncoder().encode(s).length,0);
  const checkpointInputsBytes=new TextEncoder().encode(JSON.stringify((conv!.memorySummary!.checkpoint as any).inputs)).length;
  const archiveInputsBytes=new TextEncoder().encode(JSON.stringify((conv!.memorySummary!.checkpointArchive as any[])[0].inputs)).length;
  const digestPiecesBytes=new TextEncoder().encode(JSON.stringify((conv as any).dailyDigestCheckpoint.pieces)).length;
  // 新格式检查点只存分片哈希，不存全文：同一组 inputs 的两种体积
  const slimCheckpointBytes=new TextEncoder().encode(JSON.stringify({hashes:inputs.map(()=>'a'.repeat(64))})).length;
  return {
   rounds:ROUNDS,conversationId:c.id,
   audit,auditV4,messageBytesV3,messageBytesV4,
   rawBytesByTable,
   markerCopiesByTable:Object.fromEntries(Object.entries(perTable).filter(([,v])=>v.markerCopies>0).map(([k,v])=>[k,v.markerCopies])),
   totalMarkerCopies,
   totalJsonBytes,
   uniqueBodyBytes,
   receiptOverlap,receiptRanges,
   legacyWindows,legacyInlineBytes,nested,
   checkpointInputsBytes,archiveInputsBytes,digestPiecesBytes,slimCheckpointBytes,
  };
 });
 phase('seed+measure');
 // 第 2 段：v4 导出 + 验证 + 恢复后正文读回
 const r2=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  const {createZipBackup,readBackupZip}=await import('/src/backupZip.ts');
  const {readBackup,verifiedCandidate}=await import('/src/backupService.ts');
  const zip=await createZipBackup({closedOtherClients:true});
  const files=await readBackupZip(zip);
  const manifest=JSON.parse(await files.find(f=>f.name.endsWith('.manifest.json'))!.text());
  const partBytesTotal=manifest.parts.reduce((n:number,p:{bytes:number})=>n+p.bytes,0);
  const verified=await readBackup(files,{mode:'verify'});
  await verified.dispose();
  const rehearsed=await readBackup(files,{mode:'rehearse'});
  const candidate=verifiedCandidate(rehearsed)!;
  const restored500=await candidate.table('messages').get('a-500');
  const restoredVariant=await candidate.table('messageVariants').get('v-500');
  const restoredCounts={messages:await candidate.table('messages').count(),pathNodes:await candidate.table('pathNodes').count(),chatBodies:await candidate.table('chatBodies').count()};
  await rehearsed.dispose();
  return {
   zipBytes:zip.size,partBytesTotal,manifestParts:manifest.parts.length,
   manifestVersion:manifest.version,manifestSchema:manifest.schemaVersion,
   verifyStatus:verified.report.status,verifyCounts:verified.report.counts,
   restored500:restored500?.content,restoredVariant:restoredVariant?.content,restoredCounts,
  };
 });
 phase('v4 zip+verify');
 // 第 3 段：同数据 v3 对照 + 排除表情包
 const r3=await page.evaluate(async()=>{
  const {createZipBackup,readBackupZip,packBackupZip}=await import('/src/backupZip.ts');
  const {createBackup,readBackup,verifiedCandidate}=await import('/src/backupService.ts');
  const snapV3=await createBackup({closedOtherClients:true,formatVersion:3});
  const zipV3=await packBackupZip(snapV3);
  await snapV3.dispose();
  const zipNoStickers=await createZipBackup({closedOtherClients:true,excludeTables:['stickerMeta','stickerImages']});
  const filesNoStickers=await readBackupZip(zipNoStickers);
  const manifestNoStickers=JSON.parse(await filesNoStickers.find(f=>f.name.endsWith('.manifest.json'))!.text());
  const verifiedNoStickers=await readBackup(filesNoStickers,{mode:'verify'});
  const rehearsedNoStickers=await readBackup(filesNoStickers,{mode:'rehearse'});
  const candidateNoStickers=verifiedCandidate(rehearsedNoStickers)!;
  const stickerCounts={stickerMeta:await candidateNoStickers.table('stickerMeta').count(),stickerImages:await candidateNoStickers.table('stickerImages').count()};
  await verifiedNoStickers.dispose();
  await rehearsedNoStickers.dispose();
  return {
   zipV3Bytes:zipV3.size,
   zipNoStickersBytes:zipNoStickers.size,excludedTables:manifestNoStickers.excludedTables,excludedStickerCounts:{meta:manifestNoStickers.tables.stickerMeta.count,images:manifestNoStickers.tables.stickerImages.count},excludedStickerSourceCounts:{meta:manifestNoStickers.tables.stickerMeta.sourceCount,images:manifestNoStickers.tables.stickerImages.sourceCount},verifyExcluded:verifiedNoStickers.report.excludedTables,stickerCounts,
  };
 });
 phase('v3+exclude');
 const r={...r1,...r2,...r3};
 console.log('AUDIT '+JSON.stringify(r,null,2));
 // 关键断言：同一条消息正文至少在 messages / messageVariants / pathNodes 三处出现
 expect(r.totalMarkerCopies).toBeGreaterThanOrEqual(3);
 expect(r.markerCopiesByTable['messages']).toBe(1);
 expect(r.markerCopiesByTable['messageVariants']).toBe(1);
 expect(r.markerCopiesByTable['pathNodes']).toBe(1);
 // 收据窗口互不重叠（总结本身是增量的），旧快照窗口是嵌套重叠的（1–100 ⊂ 1–200 ⊂ 1–300）
 expect(r.receiptOverlap).toBe(0);
 expect(r.nested).toBe(true);
 expect(r.legacyWindows).toHaveLength(3);
 // 新格式 v4：同一份数据，消息/记忆部分的序列化体积必须明显小于 v3
 expect(r.manifestVersion).toBe(4);
 expect(r.manifestSchema).toBe(10);
 expect(r.auditV4.totalBytes).toBeLessThan(r.audit.totalBytes);
 expect(r.messageBytesV4).toBeLessThan(r.messageBytesV3 * 0.5);
 expect(r.zipBytes).toBeLessThan(r.zipV3Bytes);
 // 新格式检查点只存哈希：同一组 inputs，瘦身后不到原来的 5%
 expect(r.slimCheckpointBytes).toBeLessThan(r.checkpointInputsBytes * 0.05);
 // 修复后备份能解开、能校验、恢复后正文一致
 expect(r.verifyStatus).toBe('verified');
 expect(r.verifyCounts.messages).toBe(2000);
 expect(r.verifyCounts.pathNodes).toBe(2000);
 expect(r.restored500).toBeDefined();
 expect(r.restoredVariant).toBe(r.restored500);
 expect(r.restoredCounts.messages).toBe(2000);
 expect(r.restoredCounts.chatBodies).toBeGreaterThan(0);
 // 排除表情包：清单记录、计数为 0 但源数保留、候选库里没有表情包行
 expect(r.excludedTables).toEqual(['stickerMeta','stickerImages']);
 expect(r.excludedStickerCounts).toEqual({meta:0,images:0});
 expect(r.excludedStickerSourceCounts).toEqual({meta:2,images:2});
 expect(r.verifyExcluded).toEqual(['stickerMeta','stickerImages']);
 expect(r.stickerCounts).toEqual({stickerMeta:0,stickerImages:0});
});
