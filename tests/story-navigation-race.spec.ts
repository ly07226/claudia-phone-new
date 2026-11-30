import {test,expect} from '@playwright/test';
import {storySeed,reply} from './storyFixture';
for(const phase of ['preflight','claim','commit'] as const)test(`离开阅读器后未提交的生成不得改写原会话 ${phase}`,async({page})=>{
 await storySeed(page);let calls=0;await page.route('https://story.test/**',route=>{calls++;return route.fulfill({json:{choices:[{message:{content:JSON.stringify(reply(calls))}}]}});});
 const before=await page.evaluate(async()=>{const {generateStory}=await import('/src/storyGeneration.ts'),{readStory}=await import('/src/storyStore.ts');const first=await generateStory('story');await generateStory('story',first.choices[0].id);return (await readStory('story')).session;});
 await page.getByRole('button',{name:'剧本',exact:true}).click();await expect(page.locator('[data-story-model]')).toHaveCount(2);
 await page.evaluate(async phase=>{
  const {Dexie}=await import('/tests/canonicalBodyFixture.ts');const {db}=await import('/src/store.ts');const original=db.worlds.get.bind(db.worlds);let release!:()=>void;const gate=new Promise<void>(r=>release=r);let reads=0;const put=db.storySessions.put.bind(db.storySessions);(window as any).__navClaims=0;
  db.storySessions.hook('updating',mods=>{if(mods.status==='generating')(window as any).__navClaims++;});
  db.worlds.get=(async(...args:any[])=>{const value=await (original as any)(...args);if(args[0]==='story'&&++reads===(phase==='preflight'?1:phase==='claim'?2:-1)){(window as any).__navPreflight=true;await (Dexie.currentTransaction?Dexie.waitFor(gate):gate);}return value;}) as any;
  db.storySessions.put=(async(...args:any[])=>{const result=await(put as any)(...args);if(phase==='commit'&&(args[0] as any).pending){(window as any).__navPreflight=true;await Dexie.waitFor(gate);}return result;}) as any;
  (window as any).__releaseNav=()=>{db.worlds.get=original;db.storySessions.put=put;release();};
 },phase);
 await page.getByRole('button',{name:'重新生成',exact:true}).click();await page.waitForFunction(()=>(window as any).__navPreflight);await page.getByRole('button',{name:'返回手机桌面',exact:true}).click();await expect(page.locator('.desktop')).toBeVisible();await page.evaluate(()=>(window as any).__releaseNav());
 const after=await page.evaluate(async()=>{const {db}=await import('/src/store.ts');await db.transaction('rw',db.worlds,db.characters,db.worldProfiles,db.storySessions,db.storyNodes,async()=>{});return {claims:(window as any).__navClaims,session:(await db.storySessions.where('worldId').equals('story').first())};});
 expect(after.claims).toBe(phase==='commit'?1:0);expect(after.session).toEqual(before);expect(calls).toBe(2);
});
for(const interruption of ['crash','navigation'] as const)test(`文档在重生中销毁后，重开阅读器会在租约过期时恢复操作且不自动付费重试 ${interruption}`,async({page,context})=>{
 const {isolatedApp}=await import('./backupBrowser');const name=await storySeed(page);let calls=0,release!:()=>void;const blocked=new Promise<void>(r=>release=r);
 await context.route('https://story.test/**',async route=>{calls++;if(calls===3){await blocked;await route.abort().catch(()=>{});return;}await route.fulfill({json:{choices:[{message:{content:JSON.stringify(reply(calls))}}]}});});
 const original=await page.evaluate(async()=>{const {generateStory}=await import('/src/storyGeneration.ts');const first=await generateStory('story');await generateStory('story',first.choices[0].id);return(await(await import('/src/storyStore.ts')).readStory('story')).session;});
 await page.getByRole('button',{name:'剧本',exact:true}).click();await page.getByRole('button',{name:'重新生成',exact:true}).click();await expect.poll(()=>calls).toBe(3);
 const pending=await page.evaluate(async()=>(await(await import('/src/store.ts')).db.storySessions.where('worldId').equals('story').first())!.pending!);
 if(interruption==='crash'){const cdp=await context.newCDPSession(page),crashed=page.waitForEvent('crash');void cdp.send('Page.crash').catch(()=>{});await crashed;}
 else{
  await page.evaluate(async()=>{const {db}=await import('/src/store.ts'),{Dexie}=await import('/tests/canonicalBodyFixture.ts');const get=db.worlds.get.bind(db.worlds);db.worlds.get=(async(...args:any[])=>{const value=await(get as any)(...args);if(args[0]==='story'){(window as any).__storyReadHeld=true;await Dexie.waitFor(new Promise<void>(()=>{}));}return value;}) as any;});
  const interruptedRead=page.evaluate(async()=>{await(await import('/src/storyStore.ts')).readStory('story');}).then(()=>'',error=>String(error));await page.waitForFunction(()=>(window as any).__storyReadHeld);await page.reload({waitUntil:'domcontentloaded'});expect(await interruptedRead).toContain('Execution context was destroyed');
 }
 await page.close();release();
 const next=await context.newPage();try{
  await next.clock.install({time:pending.expiresAt-60000});await isolatedApp(next,name);await next.evaluate(async()=>{await(await import('/src/spaces.ts')).useSpaces.getState().enterSpace('world:story');(await import('/src/store.ts')).usePhone.getState().set({activeApp:'剧本'});});
  const button=next.getByRole('button',{name:'重新生成',exact:true});await expect(next.locator('[data-story-model]')).toHaveCount(2);await expect(button).toBeDisabled();
  const preserved=await next.evaluate(async()=>(await(await import('/src/store.ts')).db.storySessions.where('worldId').equals('story').first())!);expect(preserved.pending?.token).toBe(pending.token);expect(preserved.headNodeId).toBe(original!.headNodeId);
  await next.clock.fastForward(60001);await expect(button).toBeEnabled();expect(calls).toBe(3);await expect(next.getByRole('status').filter({hasText:'上次生成已中断'})).toBeVisible();
  await button.click();await expect.poll(()=>calls).toBe(4);await expect.poll(async()=>next.evaluate(async()=>(await(await import('/src/store.ts')).db.storySessions.where('worldId').equals('story').first())!.headNodeId)).not.toBe(original!.headNodeId);await expect(next.locator('[data-story-model]')).toHaveCount(2);
 }finally{release();await next.close();}
});
