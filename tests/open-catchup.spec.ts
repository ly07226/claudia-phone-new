import {test, expect, type Page} from '@playwright/test';
import {isolatedApp} from './backupBrowser';
import {preferenceFact, routinePlan} from './summaryQualityFixture';

const LIFE = {focus: '阅读', mood: '平静但有点好奇', updates: [], events: [{title: '正在阅读一本书', detail: '读到一个有趣的问题，尚未读完。', level: 'continuing', actor: 'self'}]};
const SUMMARY_OUTPUT = {memories: [routinePlan(), preferenceFact()]};

/** 按请求正文分流：总结 / 生活 / 朋友圈 / 主动消息共用同一个模拟 API。 */
async function mockAll(page: Page, mode: 'ok' | 'summary-fail' | 'life-fail' = 'ok') {
 let calls = 0;
 await page.route('https://catchup.test/**', r => {
  calls++;
  const body = r.request().postDataJSON();
  const text = JSON.stringify(body);
  if (mode === 'summary-fail' && text.includes('memories')) return r.fulfill({status: 500, json: {error: {message: 'synthetic failure'}}});
  if (mode === 'life-fail' && text.includes('模拟角色自己的生活')) return r.abort('failed');
  if (text.includes('memories')) return r.fulfill({json: {choices: [{message: {content: JSON.stringify(SUMMARY_OUTPUT)}, finish_reason: 'stop'}]}});
  if (text.includes('模拟角色自己的生活')) return r.fulfill({json: {choices: [{message: {content: JSON.stringify(LIFE)}, finish_reason: 'stop'}]}});
  if (text.includes('只输出一条待发布的文字')) return r.fulfill({json: {choices: [{message: {content: '今天天气很好，适合看书。'}, finish_reason: 'stop'}]}});
  return r.fulfill({json: {choices: [{message: {content: '想你了，今天过得怎么样？'}, finish_reason: 'stop'}]}});
 });
 return () => calls;
}

async function seed(page: Page) {
 await isolatedApp(page, 'open-catchup-' + crypto.randomUUID());
 return page.evaluate(async () => {
  const {db} = await import('/src/store.ts');
  const now = Date.now();
  for (const id of ['catch-a', 'catch-b']) await db.characters.put({id, name: id, persona: '性格嘴硬，职业是编辑，喜欢读书。', speakingStyle: '简洁幽默'});
  await db.apiConfigs.put({id: 'catch-api', name: '模拟', provider: 'openai-compatible', baseUrl: 'https://catchup.test/v1', model: 'mock', maxTokens: 3000, temperature: .7, enabled: true, isDefault: true, createdAt: 1, updatedAt: 1});
  await db.apiCredentials.put({configId: 'catch-api', apiKey: 'synthetic-only'});
  const {getConversation} = await import('/src/chatService.ts');
  // 总结：40 轮待总结，已启用，间隔 40。
  const summary = await getConversation('catch-a');
  const rows = [];
  for (let i = 1; i <= 40; i++) {
   rows.push({id: summary.id + 'u' + i, conversationId: summary.id, role: 'user', content: '第' + i + '轮：我们约定周末看展览', createdAt: i * 2});
   rows.push({id: summary.id + 'a' + i, conversationId: summary.id, role: 'assistant', content: '第' + i + '轮：我喜欢画展。这是承诺，还没有完成。', createdAt: i * 2 + 1});
  }
  await db.messages.bulkPut(rows);
  // 真实会话在聊天时就已建好时间线；先建好，避免总结认领时初始化时间线与生活推进的来源校验撞车。
  await (await import('/src/timelines.ts')).getCurrentTimeline(summary.id);
  const m = await import('/src/memoryStore.ts');
  const scope = await m.getMemoryScope(summary.id);
  await (await import('/src/memorySummary.ts')).saveSummarySettings(scope, true, 40);
  // 生活：7 小时没推进，已启用（应补推一次，不按小时补推多次）。
  const life = await import('/src/characterLife.ts');
  await life.changeCharacterLife('catch-a', s => {s.enabled = true; s.lastAdvancedAt = now - 7 * 3600000;});
  // 朋友圈：上次发布时间 13 小时前，间隔 6 小时，错过 3 次（含当前这次）。
  const {changeChatHub} = await import('/src/chatHubStore.ts');
  await changeChatHub(h => {h.auto.enabled = true; h.auto.hours = 6; h.auto.nextAt = now - 13 * 3600000;});
  // 主动消息：另一位好友，3 小时前就该发，概率 100%。
  const proactive = await getConversation('catch-b');
  await db.conversations.update(proactive.id, {createdAt: now - 3 * 3600000, chatSettings: {proactiveEnabled: true, proactiveHours: .5, proactiveEnabledAt: now - 3 * 3600000, proactiveProbability: 100}});
  await db.messages.bulkPut([{id: proactive.id + '-u', conversationId: proactive.id, role: 'user', content: '在吗', createdAt: now - 3 * 3600000}]);
  return {summary: summary.id, proactive: proactive.id};
 });
}

const ZERO_DELAYS = {proactive: 0, summary: 0, life: 0, social: 0};

test('纯函数：错峰间隔、错过次数、过期收集按到期时间排序且不重复已完成任务', async ({page}) => {
 await isolatedApp(page, 'open-catchup-pure-' + crypto.randomUUID());
 const r = await page.evaluate(async () => {
  const o = await import('/src/openCatchup.ts');
  const now = 1000000000000;
  return {
   stagger: [o.staggerDelayMs(0), o.staggerDelayMs(1), o.staggerDelayMs(2)],
   missed: [o.missedSocialPosts(now - 13 * 3600000, 6, now), o.missedSocialPosts(now - 1 * 3600000, 6, now), o.missedSocialPosts(now + 3600000, 6, now), o.missedSocialPosts(undefined, 6, now)],
   plan: o.collectOverdueTasks(now, {
    summaries: [
     {conversationId: 'done', enabled: true, pending: 0, interval: 40, jobFailed: false, jobRunning: false},
     {conversationId: 'due-later', enabled: true, pending: 40, interval: 40, jobStartedAt: now - 1000, jobFailed: false, jobRunning: false},
     {conversationId: 'failed', enabled: true, pending: 5, interval: 40, jobStartedAt: now - 5000, jobFailed: true, jobRunning: false},
     {conversationId: 'disabled', enabled: false, pending: 99, interval: 40, jobFailed: false, jobRunning: false},
    ],
    lives: [
     {characterId: 'life-due', enabled: true, lastAdvancedAt: now - 7 * 3600000, attemptRunning: false},
     {characterId: 'life-fresh', enabled: true, lastAdvancedAt: now - 3600000, attemptRunning: false},
    ],
    social: {enabled: true, nextAt: now - 13 * 3600000, hours: 6},
    proactive: [
     {conversationId: 'p-late', deadline: now - 2000},
     {conversationId: 'p-early', deadline: now - 9000},
     {conversationId: 'p-future', deadline: now + 60000},
    ],
   }),
  };
 });
 expect(r.stagger).toEqual([180000, 660000, 1140000]);
 expect(r.missed).toEqual([3, 1, 0, 0]);
 expect(r.plan.map(p => p.kind + ':' + p.key)).toEqual([
  'social:social', 'life:life-due', 'proactive:p-early', 'summary:failed', 'proactive:p-late', 'summary:due-later',
 ]);
 expect(r.plan.find(p => p.kind === 'social')?.count).toBe(3);
});

test('锁屏 3 小时后打开：过期任务按顺序补发，已完成的任务不重复触发', async ({page}) => {
 // 先注册模拟 API：App 自带的调度器也可能在播种期间触发一次主动消息，路由必须先就位。
 await mockAll(page);
 const ids = await seed(page);
 const plan = await page.evaluate(async delays => (await import('/src/openCatchup.ts')).runOpenCatchup({delays}), ZERO_DELAYS);
 // 主动消息可能已被 App 自带调度器按同一到期顺序先发走（scanProactiveMessages 已按 deadline 排序），
 // 补发计划里不再重复出现它；总结 / 生活 / 朋友圈三条必须在计划里。
 expect(plan.map(p => p.kind).sort()).toEqual(['life', 'social', 'summary']);
 await expect.poll(async () => page.evaluate(async id => {
  const {db} = await import('/src/store.ts');
  const m = await import('/src/memoryStore.ts');
  const s = await (await import('/src/memorySummary.ts')).summaryStatus(await m.getMemoryScope(id));
  const life = await (await import('/src/characterLife.ts')).readCharacterLife('catch-a');
  return {receipts: s.receipts, lifeEvents: life.events.length, posts: (await db.themes.get('global'))?.chatHub?.posts.length ?? 0};
 }, ids.summary), {timeout: 60000}).toMatchObject({receipts: 1, lifeEvents: 1, posts: 1});
 // 先记下各任务的完成状态：总结收据、生活事件、朋友圈首条、主动消息各 1 条。
 const before = await page.evaluate(async ids => {
  const {db} = await import('/src/store.ts');
  const m = await import('/src/memoryStore.ts');
  const s = await import('/src/memorySummary.ts');
  const life = await import('/src/characterLife.ts');
  const hub = (await db.themes.get('global'))?.chatHub;
  const conv = await db.conversations.get(ids.summary);
  return {
   receipts: (await s.summaryStatus(await m.getMemoryScope(ids.summary))).receipts,
   storedReceipts: conv?.memorySummary?.receipts.length ?? -1,
   jobStatus: conv?.memorySummary?.job?.status, jobError: conv?.memorySummary?.job?.error,
   lifeEvents: (await life.readCharacterLife('catch-a')).events.length,
   posts: hub?.posts.length ?? 0,
   proactive: await db.messages.where('conversationId').equals(ids.proactive).count(),
   catchupPosts: hub?.auto.catchupPosts,
  };
 }, ids);
 expect(before.receipts).toBe(1);
 expect(before.lifeEvents).toBe(1);
 expect(before.posts).toBeGreaterThanOrEqual(1);
 expect(before.proactive).toBeGreaterThanOrEqual(2);
 // 余量可能已被 30 秒一次的朋友圈调度提前消耗一条（测试把首条间隔设为 0），只要求余量登记过、总数最终能到 3 条。
 // 朋友圈余下错峰补发：把错峰时间拨到现在，依次触发，不重复、不爆发。
 for (let attempt = 0; attempt < 4; attempt++) {
  const count = await page.evaluate(async () => (await (await import('/src/store.ts')).db.themes.get('global'))?.chatHub?.posts.length ?? 0);
  if (count >= 3) break;
  await page.evaluate(async () => {
   const {changeChatHub} = await import('/src/chatHubStore.ts');
   await changeChatHub(h => {if (h.auto.catchupPosts) h.auto.catchupNextAt = Date.now();});
   await (await import('/src/socialGeneration.ts')).runSocialSchedule(Date.now());
  });
  await expect.poll(async () => page.evaluate(async () => (await (await import('/src/store.ts')).db.themes.get('global'))?.chatHub?.posts.length ?? 0), {timeout: 15000}).toBeGreaterThan(count);
 }
 const hub = await page.evaluate(async () => (await (await import('/src/store.ts')).db.themes.get('global'))?.chatHub);
 expect(hub?.auto.catchupPosts).toBeUndefined();
 expect(hub?.posts.length).toBe(3);
 // 再跑一次打开补发：已完成的任务不再触发。
 await page.evaluate(async delays => (await import('/src/openCatchup.ts')).runOpenCatchup({delays}), ZERO_DELAYS);
 await page.waitForTimeout(3000);
 const after = await page.evaluate(async ids => {
  const {db} = await import('/src/store.ts');
  const m = await import('/src/memoryStore.ts');
  const s = await import('/src/memorySummary.ts');
  const life = await import('/src/characterLife.ts');
  const hub = (await db.themes.get('global'))?.chatHub;
  return {
   receipts: (await s.summaryStatus(await m.getMemoryScope(ids.summary))).receipts,
   lifeEvents: (await life.readCharacterLife('catch-a')).events.length,
   posts: hub?.posts.length ?? 0,
   proactive: await db.messages.where('conversationId').equals(ids.proactive).count(),
  };
 }, ids);
 expect(after.receipts).toBe(1);
 expect(after.lifeEvents).toBe(1);
 expect(after.posts).toBe(3);
 expect(after.proactive).toBe(before.proactive);
});

test('补发失败不锁死：总结失败后不置手动恢复，手动重试仍可成功', async ({page}) => {
 const ids = await seed(page);
 await mockAll(page, 'summary-fail');
 await page.evaluate(async delays => (await import('/src/openCatchup.ts')).runOpenCatchup({delays}), ZERO_DELAYS);
 await expect.poll(async () => page.evaluate(async id => {
  const m = await import('/src/memoryStore.ts');
  const s = await (await import('/src/memorySummary.ts')).summaryStatus(await m.getMemoryScope(id));
  return s.job?.status;
 }, ids.summary), {timeout: 30000}).toBe('failed');
 const failed = await page.evaluate(async id => {
  const m = await import('/src/memoryStore.ts');
  return (await import('/src/memorySummary.ts')).summaryStatus(await m.getMemoryScope(id));
 }, ids.summary);
 expect(failed.job?.error).toBe('provider');
 expect(failed.requiresManualResume).toBeFalsy();
 expect(failed.receipts).toBe(0);
 await page.unroute('https://catchup.test/**');
 await mockAll(page, 'ok');
 await page.evaluate(async id => {
  const m = await import('/src/memoryStore.ts');
  await (await import('/src/memorySummary.ts')).runMemorySummary(await m.getMemoryScope(id), true);
 }, ids.summary);
 await expect.poll(async () => page.evaluate(async id => {
  const m = await import('/src/memoryStore.ts');
  return (await (await import('/src/memorySummary.ts')).summaryStatus(await m.getMemoryScope(id))).receipts;
 }, ids.summary), {timeout: 30000}).toBe(1);
});

test('补发失败不锁死：生活失败后只冷却 30 分钟，不锁 6 小时，普通自动路径不立即重试', async ({page}) => {
 await seed(page);
 const calls = await mockAll(page, 'life-fail');
 await page.evaluate(async delays => (await import('/src/openCatchup.ts')).runOpenCatchup({delays}), ZERO_DELAYS);
 await expect.poll(async () => page.evaluate(async () => (await (await import('/src/characterLife.ts')).readCharacterLife('catch-a')).attempt?.status), {timeout: 30000}).toBe('failed');
 const state = await page.evaluate(async () => (await (await import('/src/characterLife.ts')).readCharacterLife('catch-a')));
 expect(state.attempt?.status).toBe('failed');
 expect(state.events).toHaveLength(0);
 // 失败时间被拨回：距上次推进只剩 30 分钟冷却，不是 fresh 的 6 小时锁。
 expect(Date.now() - (state.attempt?.at ?? 0)).toBeGreaterThan(5 * 3600000);
 // 普通自动路径（非补发）在冷却内不立即重试、不产生新的付费请求。
 const before = calls();
 await page.evaluate(async () => (await import('/src/characterLifeGeneration.ts')).runCharacterLife('catch-a'));
 expect(calls()).toBe(before);
});

test('主动消息按到期时间顺序补发：先到期的先发', async ({page}) => {
 await mockAll(page);
 await isolatedApp(page, 'open-catchup-proactive-' + crypto.randomUUID());
 const ids = await page.evaluate(async () => {
  const {db} = await import('/src/store.ts');
  const now = Date.now();
  for (const id of ['early', 'late']) await db.characters.put({id, name: id, persona: '角色资料'});
  await db.apiConfigs.put({id: 'catch-api', name: '模拟', provider: 'openai-compatible', baseUrl: 'https://catchup.test/v1', model: 'mock', maxTokens: 3000, temperature: .7, enabled: true, isDefault: true, createdAt: 1, updatedAt: 1});
  await db.apiCredentials.put({configId: 'catch-api', apiKey: 'synthetic-only'});
  const {getConversation} = await import('/src/chatService.ts');
  const out: Record<string, string> = {};
  for (const [id, hoursAgo] of [['early', 3], ['late', 1]] as const) {
   const c = await getConversation(id);
   await db.conversations.update(c.id, {createdAt: now - hoursAgo * 3600000, chatSettings: {proactiveEnabled: true, proactiveHours: .5, proactiveEnabledAt: now - hoursAgo * 3600000, proactiveProbability: 100}});
   await db.messages.bulkPut([{id: c.id + '-u', conversationId: c.id, role: 'user', content: '在吗', createdAt: now - hoursAgo * 3600000}]);
   out[id] = c.id;
  }
  return out;
 });
 // 两次扫描各发一条；无论是直接调用还是 App 自带调度器触发，先到期的那位一定先收到。
 await page.evaluate(async () => {
  const s = await import('/src/proactiveMessages.ts');
  await s.scanProactiveMessages();
  await s.scanProactiveMessages();
 });
 await expect.poll(async () => page.evaluate(async ids => {
  const {db} = await import('/src/store.ts');
  const read = async (id: string) => (await db.messages.where('conversationId').equals(id).toArray()).filter(m => m.role === 'assistant').map(m => m.createdAt);
  return {early: await read(ids.early), late: await read(ids.late)};
 }, ids), {timeout: 30000}).toMatchObject({early: [expect.any(Number)], late: [expect.any(Number)]});
 const sent = await page.evaluate(async ids => {
  const {db} = await import('/src/store.ts');
  const read = async (id: string) => (await db.messages.where('conversationId').equals(id).toArray()).filter(m => m.role === 'assistant').map(m => m.createdAt);
  return {early: await read(ids.early), late: await read(ids.late)};
 }, ids);
 expect(sent.early).toHaveLength(1);
 expect(sent.late).toHaveLength(1);
 expect(sent.early[0]).toBeLessThanOrEqual(sent.late[0]);
});
