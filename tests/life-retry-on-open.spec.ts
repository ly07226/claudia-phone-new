import {test, expect, type Page} from '@playwright/test';
import {isolatedApp} from './backupBrowser';

const LIFE = {focus: '阅读', mood: '平静但有点好奇', updates: [], events: [{title: '正在阅读一本书', detail: '读到一个有趣的问题，尚未读完。', level: 'continuing', actor: 'self'}]};

async function mockLife(page: Page) {
 await page.route('https://retry.test/**', r => r.fulfill({json: {choices: [{message: {content: JSON.stringify(LIFE)}, finish_reason: 'stop'}]}}));
}

async function seedLife(page: Page, opts: {lastAdvancedAtMsAgo?: number; attempt?: {token: string; status: 'running'; at: number}} = {}) {
 await isolatedApp(page, 'life-retry-' + crypto.randomUUID());
 await page.evaluate(async (o) => {
  const {db, usePhone} = await import('/src/store.ts');
  await db.characters.put({id: 'retry-a', name: 'retry-a', persona: '性格嘴硬，职业是编辑，喜欢读书。', speakingStyle: '简洁幽默'});
  await db.apiConfigs.put({id: 'retry-api', name: '模拟', provider: 'openai-compatible', baseUrl: 'https://retry.test/v1', model: 'mock', maxTokens: 3000, temperature: .7, enabled: true, isDefault: true, createdAt: 1, updatedAt: 1});
  await db.apiCredentials.put({configId: 'retry-api', apiKey: 'synthetic-only'});
  const {getConversation} = await import('/src/chatService.ts');
  const c = await getConversation('retry-a');
  await (await import('/src/timelines.ts')).getCurrentTimeline(c.id);
  const life = await import('/src/characterLife.ts');
  await life.changeCharacterLife('retry-a', s => {
   s.enabled = true;
   s.lastAdvancedAt = Date.now() - (o.lastAdvancedAtMsAgo ?? 7 * 24 * 3600000);
   if (o.attempt) s.attempt = o.attempt as any;
  });
  await usePhone.getState().reload();
 }, opts);
}

test('中断的尝试 30 分钟后就能再试，不用等 6 小时', async ({page}) => {
 await mockLife(page);
 await seedLife(page, {attempt: {token: 'old-token', status: 'running', at: Date.now() - 10 * 60000}});
 // 第一次调用：只标记中断，不启动新一轮。
 const marked = await page.evaluate(async () => {
  const g = await import('/src/characterLifeGeneration.ts');
  const m = await import('/src/characterLife.ts');
  const r = await g.runCharacterLife('retry-a');
  const s = await m.readCharacterLife('retry-a');
  return {returned: r, status: s.attempt?.status, at: s.attempt?.at, error: s.attempt?.error};
 });
 expect(marked.returned).toBeNull();
 expect(marked.status).toBe('failed');
 expect(marked.error).toContain('上次请求中断');
 // 标记时间被拨回：距上次推进只剩 30 分钟冷却，不是 fresh 的 6 小时锁。
 const ageMs = Date.now() - (marked.at ?? 0);
 expect(ageMs).toBeGreaterThan(5 * 3600000);
 expect(ageMs).toBeLessThan(6 * 3600000);
 // 31 分钟后：常规自动路径可以再试，不用等满 6 小时。
 const retried = await page.evaluate(async () => {
  const g = await import('/src/characterLifeGeneration.ts');
  const m = await import('/src/characterLife.ts');
  const r = await g.runCharacterLife('retry-a', false, Date.now() + 31 * 60000);
  const s = await m.readCharacterLife('retry-a');
  return {ok: !!r, status: s.attempt?.status, events: s.events.length};
 });
 expect(retried.ok).toBe(true);
 expect(retried.status).toBe('succeeded');
 expect(retried.events).toBe(1);
});

test('过期好几天的生活任务打开后尽快触发，不用等 120 秒', async ({page}) => {
 await mockLife(page);
 await seedLife(page);
 await page.evaluate(async () => (await import('/src/openCatchup.ts')).runOpenCatchup());
 await expect.poll(async () => page.evaluate(async () => (await (await import('/src/characterLife.ts')).readCharacterLife('retry-a')).events.length), {timeout: 30000}).toBe(1);
});

test('到点时锁屏丢掉的机会切回前台后会补试', async ({page}) => {
 await mockLife(page);
 await seedLife(page);
 // 先排期（页面可见），再把页面藏起来，让到点的那次触发落到“藏起来”分支。
 await page.evaluate(async () => (await import('/src/openCatchup.ts')).runOpenCatchup({delays: {life: 2000, proactive: 0, summary: 0, social: 0}, retryDelayMs: 1000}));
 await page.evaluate(() => { Object.defineProperty(document, 'hidden', {value: true, configurable: true}); });
 await page.waitForTimeout(2500);
 await page.evaluate(() => { Reflect.deleteProperty(document, 'hidden'); });
 await expect.poll(async () => page.evaluate(async () => (await (await import('/src/characterLife.ts')).readCharacterLife('retry-a')).events.length), {timeout: 15000}).toBe(1);
});

test('面板诊断行：显示上次尝试时间与接口，专用 API 可测连通性', async ({page}) => {
 await mockLife(page);
 await seedLife(page);
 await page.evaluate(async () => { (await import('/src/store.ts')).usePhone.getState().set({activeApp: '手记'}); });
 await page.getByLabel('当前角色', {exact: true}).selectOption('retry-a');
 await page.getByRole('button', {name: '生活', exact: true}).click();
 await page.getByText('生活引擎设置与手动推进').click();
 await expect(page.locator('.pn-life')).toContainText('上次尝试');
 await expect(page.locator('.pn-life')).toContainText('接口：聊天 API');
 expect(await page.getByRole('button', {name: '测试连通性'}).count()).toBe(0);
 // 开启专用 API 后显示“专用 API”和测试按钮，点按后连通正常。
 await page.evaluate(async () => {
  const {saveSummaryApi} = await import('/src/dedicatedSummaryApi.ts');
  await saveSummaryApi({provider: 'openai-compatible', baseUrl: 'https://retry.test/v1', model: 'mock', apiKey: 'synthetic-only', temperature: .7, maxTokens: 3000, enabled: true});
 });
 await expect(page.locator('.pn-life')).toContainText('接口：专用 API');
 await page.getByRole('button', {name: '测试连通性'}).click();
 await expect(page.locator('.pn-life')).toContainText('连通正常');
});
