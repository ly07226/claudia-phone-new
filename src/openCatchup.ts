import {db} from './store';
import {isChatOpening,onChatOpenIdle} from './chatOpenGate';
import {acquireAutomationScheduler} from './automationSchedulerLease';
import {tryAutoSummary,summaryStatus} from './memorySummary';
import {getMemoryScope} from './memoryStore';
import {characterLifePrefix,changeCharacterLife,readCharacterLife} from './characterLife';
import {lifeInterval, lifeRetryCooldownMs, runCharacterLife} from './characterLifeGeneration';
import {runSocialSchedule} from './socialGeneration';
import {changeChatHub} from './chatHubStore';
import {CATCHUP_SOCIAL_FIRST_DELAY_MS,CATCHUP_SOCIAL_SPACING_MS} from './chatHubTypes';
import {proactiveDeadline,scanProactiveMessages} from './proactiveMessages';

/**
 * 打开补发（open catch-up），按 Float 的模式：
 * 任务按持久化到期时间存着，锁屏/关掉页面后到期时间还在；
 * 每次打开或切回前台，立刻检查过期任务，按原定时间顺序、错峰补发；
 * 补发失败只留待下次轮询再试，不锁死自动路径。
 * 不改任务本身的大小和格式：不拆分片、不改 JSON 解析。
 */

export const CATCHUP_LIFE_COOLDOWN_MS = lifeRetryCooldownMs;
/** 生活任务过期超过一天：打开就尽快试一次，不等 120 秒错峰。 */
export const CATCHUP_LIFE_LONG_OVERDUE_MS = 24 * 3600000;
export const CATCHUP_LIFE_PROMPT_DELAY_MS = 10000;
/** 到点时页面藏起来/离线/正在打开聊天：这次机会不丢，30 秒后再试。 */
export const CATCHUP_RETRY_DELAY_MS = 30000;

export type CatchupKind = 'summary' | 'life' | 'social' | 'proactive';
export interface CatchupItem {kind: CatchupKind; key: string; dueAt: number; count?: number}

/** Float moments 错峰：首条 3 分钟后，之后每条间隔约 8 分钟。 */
export function staggerDelayMs(index: number, baseMs = CATCHUP_SOCIAL_FIRST_DELAY_MS, spacingMs = CATCHUP_SOCIAL_SPACING_MS): number {
 return baseMs + Math.max(0, index) * spacingMs;
}

/** 朋友圈错过几个发布周期（含当前到期这一次），最多补 3 条。 */
export function missedSocialPosts(nextAt: number | undefined, hours: number, now: number, max = 3): number {
 if (nextAt === undefined || nextAt > now) return 0;
 const interval = Math.max(2, hours) * 3600000;
 return Math.min(max, Math.floor((now - nextAt) / interval) + 1);
}

export interface OverdueInput {
 summaries: {conversationId: string; enabled: boolean; pending: number; interval: number; jobStartedAt?: number; jobFailed: boolean; jobRunning: boolean}[];
 lives: {characterId: string; enabled: boolean; lastAdvancedAt: number; attemptRunning: boolean}[];
 social: {enabled: boolean; nextAt?: number; hours: number} | null;
 proactive: {conversationId: string; deadline: number}[];
}

/** 纯函数：从持久化状态算出过期任务，按到期时间升序；已完成/未到期/未启用的不进补发。 */
export function collectOverdueTasks(now: number, input: OverdueInput): CatchupItem[] {
 const items: CatchupItem[] = [];
 const kindOrder: Record<CatchupKind, number> = {proactive: 0, summary: 1, life: 2, social: 3};
 for (const s of input.summaries) {
  if (!s.enabled || s.jobRunning) continue;
  if (s.pending >= s.interval || s.jobFailed) items.push({kind: 'summary', key: s.conversationId, dueAt: s.jobStartedAt ?? now});
 }
 for (const l of input.lives) {
  if (!l.enabled || l.attemptRunning) continue;
  if (now - l.lastAdvancedAt >= lifeInterval) items.push({kind: 'life', key: l.characterId, dueAt: l.lastAdvancedAt + lifeInterval});
 }
 if (input.social?.enabled) {
  const missed = missedSocialPosts(input.social.nextAt, input.social.hours, now);
  if (missed > 0) items.push({kind: 'social', key: 'social', dueAt: input.social.nextAt ?? now, count: missed});
 }
 for (const p of input.proactive) {
  if (p.deadline <= now) items.push({kind: 'proactive', key: p.conversationId, dueAt: p.deadline});
 }
 return items.sort((a, b) => a.dueAt - b.dueAt || kindOrder[a.kind] - kindOrder[b.kind] || a.key.localeCompare(b.key));
}

export interface OpenCatchupOptions {
 now?: number;
 admitted?: () => boolean;
 /** 测试用：覆盖各任务的首发延迟；生产默认值见 DEFAULT_DELAYS。 */
 delays?: Partial<Record<CatchupKind, number>>;
 /** 测试用：到点时页面藏起来/离线/正在打开聊天的重试间隔；生产默认 30 秒。 */
 retryDelayMs?: number;
}

const DEFAULT_DELAYS: Record<CatchupKind, number> = {
 proactive: 3000,
 summary: 10000,
 life: 120000,
 social: CATCHUP_SOCIAL_FIRST_DELAY_MS,
};

const TRANSIENT_LOCK_KINDS = new Set(['quota', 'auth', 'safety', 'configuration']);
const scheduled = new Set<string>();

/** 排期一次补发；已排期的不重复排。 */
function scheduleFire(item: CatchupItem, admitted: () => boolean, delay: number, socialFirstDelayMs: number, retryDelayMs: number): void {
 const key = item.kind + ':' + item.key;
 if (scheduled.has(key)) return;
 scheduled.add(key);
 setTimeout(() => void fire(item, admitted, Date.now(), socialFirstDelayMs, retryDelayMs), delay);
}

async function clearCatchupSummaryLock(conversationId: string): Promise<void> {
 await db.transaction('rw', db.conversations, async () => {
  const c = await db.conversations.get(conversationId);
  const state = c?.memorySummary;
  if (!state?.requiresManualResume || !state.job || state.job.status !== 'failed') return;
  if (state.job.failureKind && TRANSIENT_LOCK_KINDS.has(state.job.failureKind)) return;
  // 补发路径的失败只冷却，不永久锁死：30 分钟冷却后自动路径可再试。
  await db.conversations.update(conversationId, {memorySummary: {...state, requiresManualResume: undefined, autoRecoveries: 0}});
 });
}

async function softenCatchupLifeFailure(characterId: string, now: number): Promise<void> {
 await changeCharacterLife(characterId, s => {
  if (s.attempt?.status !== 'failed') return;
  // 补发失败不锁 6 小时：只保留 30 分钟冷却，下次轮询可再试；错误原文保留在界面上。
  s.attempt = {...s.attempt, at: now - lifeInterval + CATCHUP_LIFE_COOLDOWN_MS};
 }).catch(() => {});
}

async function fire(item: CatchupItem, admitted: () => boolean, now: number, socialFirstDelayMs = CATCHUP_SOCIAL_FIRST_DELAY_MS, retryDelayMs = CATCHUP_RETRY_DELAY_MS): Promise<void> {
 scheduled.delete(item.kind + ':' + item.key);
 if (!admitted() || document.hidden || !navigator.onLine) {
  // 到点时页面藏起来、离线或正在打开聊天：这次机会不丢，稍后再试；
  // 切回前台时 wake() 也会重新排期，scheduled 集合保证不重复排期。
  scheduleFire(item, admitted, retryDelayMs, socialFirstDelayMs, retryDelayMs);
  return;
 }
 try {
  if (item.kind === 'summary') {
   await tryAutoSummary(item.key, admitted);
   await clearCatchupSummaryLock(item.key);
  } else if (item.kind === 'life') {
   const state = await readCharacterLife(item.key).catch(() => undefined);
   if (!state?.enabled || now - state.lastAdvancedAt < lifeInterval) return;
   try {
    await runCharacterLife(item.key, false, Date.now(), admitted, true);
   } catch {
    // 发请求前的来源校验失败（例如总结同时初始化了时间线）说明还没花钱，
    // 重抓一次来源再试一次；其他失败（包括保存阶段）不重试，留待下次轮询。
    const attempt = (await readCharacterLife(item.key).catch(() => undefined))?.attempt;
    const preflightSourceChanged = attempt?.status === 'failed' && /^AI 请求：(聊天路径|聊天来源|角色设定)已变化/.test(attempt.error ?? '');
    if (preflightSourceChanged) {
     try {
      await runCharacterLife(item.key, false, Date.now(), admitted, true);
     } catch {
      await softenCatchupLifeFailure(item.key, Date.now());
     }
    } else {
     await softenCatchupLifeFailure(item.key, Date.now());
    }
   }
  } else if (item.kind === 'social') {
   // 首条到期发帖由现有朋友圈调度立即处理；这里只登记错峰补发的余量，
   // 余下几条按 Float 的错峰间隔由 runSocialSchedule 依次发出。
   const extra = Math.max(0, (item.count ?? 1) - 1);
   if (!extra) return;
   const hub = (await db.themes.get('global'))?.chatHub;
   if (!hub?.auto.enabled || (hub.auto.catchupPosts ?? 0) > 0) return;
   await changeChatHub(h => {
    if (!h.auto.enabled || (h.auto.catchupPosts ?? 0) > 0) return;
    h.auto.catchupPosts = extra;
    h.auto.catchupNextAt = Date.now() + socialFirstDelayMs;
   });
   // 触发一次调度检查；真正发帖仍由错峰时间与朋友圈任务锁决定。
   await runSocialSchedule(Date.now(), admitted);
  } else {
   await scanProactiveMessages(admitted);
  }
 } catch {
  // 补发失败不抛到调用方：留待下次轮询再试，各任务自己的失败记录仍在原处。
 }
}

/** 启动/切回前台时做一次过期检查，过期任务按原定时间顺序、错峰补发。返回补发计划（已排期，未必已完成）。 */
export async function runOpenCatchup(options: OpenCatchupOptions = {}): Promise<CatchupItem[]> {
 const now = options.now ?? Date.now();
 const admitted = options.admitted ?? (() => !isChatOpening());
 if (!admitted() || document.hidden || !navigator.onLine) return [];
 const delays = {...DEFAULT_DELAYS, ...options.delays};
 const summaries: OverdueInput['summaries'] = [];
 for (const c of await db.conversations.toArray()) {
  if (!c.memorySummary?.enabled) continue;
  const status = await summaryStatus(await getMemoryScope(c.id)).catch(() => undefined);
  if (!status) continue;
  summaries.push({
   conversationId: c.id, enabled: true, pending: status.pending, interval: status.interval,
   jobStartedAt: status.job?.startedAt, jobFailed: status.job?.status === 'failed',
   jobRunning: status.job?.status === 'running' && Date.now() < (status.job.leaseUntil ?? 0),
  });
 }
 const lives: OverdueInput['lives'] = [];
 for (const row of await db.themes.where(':id').startsWith(characterLifePrefix).toArray()) {
  const state = (row as {characterLife?: {characterId: string; enabled?: boolean; lastAdvancedAt?: number; attempt?: {status: string; at: number}}}).characterLife;
  if (!state) continue;
  lives.push({
   characterId: state.characterId, enabled: state.enabled === true,
   lastAdvancedAt: state.lastAdvancedAt ?? 0,
   attemptRunning: state.attempt?.status === 'running' && now - state.attempt.at < 180000,
  });
 }
 const hub = (await db.themes.get('global'))?.chatHub;
 const social = hub?.auto ? {enabled: hub.auto.enabled, nextAt: hub.auto.nextAt, hours: hub.auto.hours} : null;
 const proactive: OverdueInput['proactive'] = [];
 for (const c of await db.conversations.toArray()) {
  const deadline = await proactiveDeadline(c).catch(() => null);
  if (deadline !== null) proactive.push({conversationId: c.id, deadline});
 }
 const plan = collectOverdueTasks(now, {summaries, lives, social, proactive});
 const perKind = new Map<CatchupKind, number>();
 for (const item of plan) {
  const index = perKind.get(item.kind) ?? 0;
  perKind.set(item.kind, index + 1);
  // 过期超过一天的生活任务：打开就尽快试一次，不等 120 秒错峰（显式传入的 delays.life 优先，测试用）。
  const base = item.kind === 'life' && options.delays?.life === undefined && now - item.dueAt >= CATCHUP_LIFE_LONG_OVERDUE_MS
   ? CATCHUP_LIFE_PROMPT_DELAY_MS
   : delays[item.kind];
  const delay = item.kind === 'social'
   ? delays.social
   : base + index * (item.kind === 'summary' ? 60000 : item.kind === 'life' ? 120000 : 30000);
  scheduleFire(item, admitted, delay, delays.social, options.retryDelayMs ?? CATCHUP_RETRY_DELAY_MS);
 }
 return plan;
}

/** 应用启动、切回可见、联网时各触发一次过期检查；跨标签页只跑一份。 */
export function installOpenCatchup(): () => void {
 return acquireAutomationScheduler('catchup', () => {
  let stopped = false;
  const wake = () => {
   if (stopped) return;
   // A chat open owns the history read: do not start catch-up planning
   // mid-open. Deferred, not dropped — it runs once the open settles.
   if (isChatOpening()) { onChatOpenIdle(wake); return; }
   void runOpenCatchup().catch(() => {});
  };
  const onVisible = () => {if (!document.hidden) wake();};
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', wake);
  window.addEventListener('online', wake);
  wake();
  return {wake, stop: () => {
   stopped = true;
   document.removeEventListener('visibilitychange', onVisible);
   window.removeEventListener('pageshow', wake);
   window.removeEventListener('online', wake);
  }};
 });
}
