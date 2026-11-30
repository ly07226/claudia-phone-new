import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
test('实际PhoneDB正文单份化，快照/编辑/回溯后旧正文仍可恢复',async({page})=>{
 const id=await seedPerformance(page,100);
 const r=await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts'),{rawRows}=await import('/tests/canonicalBodyFixture.ts'),{bodyStore,collectUnreferencedChatBodies}=await import('/src/canonicalChatBodies.ts'),{activeMessages}=await import('/src/messagePath.ts'),{editMessage,restoreSnapshot}=await import('/src/messageOperations.ts');
  const before=await activeMessages(id),rawMessages=await rawRows(db,'messages'),rawNodes=await rawRows(db,'pathNodes');const bodies=(await rawRows(db,bodyStore)).filter(r=>/^[a-f0-9]{64}$/.test(r.id)).length;
  await editMessage(id,'m0','编辑后的实际模拟消息',true);const snapshot=(await db.conversationSnapshots.where('conversationId').equals(id).toArray())[0];let after:string|undefined;do{const gc=await collectUnreferencedChatBodies(db,8,after);after=gc.done?undefined:gc.nextCursor;}while(after);
  await restoreSnapshot(id,snapshot.id);return {before,restored:await activeMessages(id),bodies,rawMessageContents:rawMessages.filter(m=>typeof m.content==='string').length,rawNodeContents:rawNodes.filter(n=>typeof n.message.content==='string').length,messages:await db.messages.where('conversationId').equals(id).count()};
 },id);
 expect(r.restored).toEqual(r.before);expect(r.messages).toBe(100);expect(r.bodies).toBe(51);expect(r.rawMessageContents).toBe(0);expect(r.rawNodeContents).toBe(0);
});
for(const encrypted of [false,true])test(`实际PhoneDB完整ZIP重读不暴露内部引用 encrypted=${encrypted}`,async({page})=>{
 const id=await seedPerformance(page,40);
 const r=await page.evaluate(async({id,encrypted})=>{const {db}=await import('/src/store.ts'),{activeMessages}=await import('/src/messagePath.ts'),{createZipBackup,readBackupZip}=await import('/src/backupZip.ts'),{prepareImport,defaultImportOptions}=await import('/src/importPlan.ts');const before=await activeMessages(id),password=encrypted?'synthetic strong storage passphrase':undefined;const zip=await createZipBackup({closedOtherClients:true,...(password?{password}:{})});const files=await readBackupZip(new File([zip],'synthetic.zip'),password);const plan=await prepareImport(files,{...defaultImportOptions,mode:'overwrite'});try{await(await import('/src/restoreService.ts')).restoreToCurrent([],{confirmed:true,plan});return {before,records:plan.preview.result.messages,active:await activeMessages(id),version:db.verno};}finally{await plan.dispose();}}, {id,encrypted});
 expect(r.version).toBe(10);expect(r.active).toEqual(r.before);expect(r.records).toBeGreaterThan(0);
});
