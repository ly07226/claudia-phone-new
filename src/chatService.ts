import {measureChatPhase} from './chatReadPerformance';
import {publishSavedChatMessage} from './chatMessageEvents';
import {stripLeakedTimeMarkers} from './timeMarkerSanitizer';
import {stripLeakedReplySections} from './replyLeakCleanup';
import {appendContinuation,validInterruption} from './chatCompletion';
import type {Message} from './chatTypes';
import {assertQuoteForSend} from './messageReferences';
import { attachmentImages, attachmentIds } from "./imageAttachments";
import { assertImageProvider } from "./chatProvider";
import { ensureTimelineInTransaction, commitTimelineProjection, latestTimelineMessage, prepareTimelineTipReplacement, timelineTables } from "./timelines";
import { reconcileApiDefault, usableApi } from "./apiSelection";
import { activeMessages } from "./messagePath";
import {
  registerGeneration,
  cancelGeneration,
  messageTables,
  snapshotPath,
  ensureVariant,
  addGeneratedVariant,
} from "./messageOperations";
import { db } from "./store";
import type { Conversation, MessageQuote } from "./chatTypes";
import { buildContext } from "./chatContext";
import { requestReply,requestChatReply } from "./chatProvider";
/** Separate authored roleplay inner voice from the visible reply in the SAME model call. */
const HEART_OPEN='[心声]';
const HEART_CLOSE='[/心声]';
export function parseHeartVoice(raw:string){
 const start=raw.lastIndexOf(HEART_OPEN),end=raw.lastIndexOf(HEART_CLOSE);
 // An incomplete metadata block must never become a visible character reply.
 if(start<0){
  const bare=extractBareHeartVoice(raw);
  if(bare)return bare;
  return {text:raw.replaceAll(HEART_CLOSE,''),heartVoice:undefined};
 }
 if(end<start)return {text:raw.slice(0,start).replaceAll(HEART_CLOSE,'').trim(),heartVoice:undefined};
 const voice=raw.slice(start+HEART_OPEN.length,end).trim();
 const text=(raw.slice(0,start)+raw.slice(end+HEART_CLOSE.length)).replaceAll(HEART_OPEN,'').replaceAll(HEART_CLOSE,'').trim();
 if(!text)return {text:'',heartVoice:undefined};
 return {text,heartVoice:voice?voice.slice(0,3000):undefined};
}
/** 模型常把心声写成行首的“心声：…”或“【心声】…”而不是 [心声] 标签。
 *  只认行首的标签形式：角色对话里正常说“我的心声是……”不会被误伤。
 *  心声内容本身有用，进心声栏，不直接删。 */
function extractBareHeartVoice(raw:string){
 const lines=raw.split('\n');
 const idx=lines.findIndex(l=>/^\s*心声：/.test(l)||/^\s*【心声】/.test(l));
 if(idx<0)return undefined;
 const m=lines[idx].match(/^\s*(?:心声：|【心声】)\s*(.*)$/);
 const voice=(m?.[1]??'').trim();
 lines.splice(idx,1);
 const text=lines.join('\n').trim();
 if(!voice)return {text,heartVoice:undefined};
 return {text,heartVoice:voice.slice(0,3000)};
}
/** “禁用动作描写”打开时，模型仍可能把整段对话包进一对引号里
 *  （旧指令写“台词”时每句都被包进“”）。只去掉首尾成对包裹整段
 *  回复的引号（“”或 ""，可多层），不碰对话中间的引号，也不碰
 *  开关关闭时的回复。 */
const WRAPPING_QUOTE_PAIRS:[string,string][]=[['“','”'],['"','"']];
export function stripWrappingQuotes(text:string){
 let out=text.trim();
 for(;;){
  const pair=WRAPPING_QUOTE_PAIRS.find(([o,c])=>out.length>=2&&out.startsWith(o)&&out.endsWith(c));
  if(!pair)break;
  out=out.slice(pair[0].length,-pair[1].length).trim();
 }
 return out;
}
function assertConversationTarget(c:Conversation,characterId:string,worldId?:string){
  if(c.characterId!==characterId||c.mode!==(worldId?'world':'daily')||(c.worldId||'')!==(worldId||''))
    throw Error('会话与当前角色或聊天空间不匹配，未读取其他角色人设。');
  return c;
}
export async function getConversation(characterId: string, worldId?: string) {
  const scopeKey=JSON.stringify([characterId,worldId?"world":"daily",worldId||""]);
  // Existing conversations are overwhelmingly the hot path. Opening one must
  // not acquire a write transaction across four unrelated object stores.
  const existing=await db.conversations.where("scopeKey").equals(scopeKey).first();
  if(existing){
    if(!(await db.characters.get(characterId)))throw Error("角色不存在。");
    if(worldId&&(!(await db.worlds.get(worldId))||!(await db.worldProfiles.where("[worldId+characterId]").equals([worldId,characterId]).first())))
      throw Error("请先关联此世界与角色。");
    return assertConversationTarget(existing,characterId,worldId);
  }
  // Only creation needs an atomic write transaction. Recheck inside the
  // transaction so concurrent navigation never creates duplicate scopes.
  return db.transaction("rw",[db.conversations,db.characters,db.worlds,db.worldProfiles],async()=>{
    if(!(await db.characters.get(characterId)))throw Error("角色不存在。");
    if(worldId&&(!(await db.worlds.get(worldId))||!(await db.worldProfiles.where("[worldId+characterId]").equals([worldId,characterId]).first())))
      throw Error("请先关联此世界与角色。");
    const current=await db.conversations.where("scopeKey").equals(scopeKey).first();
    if(current)return assertConversationTarget(current,characterId,worldId);
    const now=Date.now();
    const created:Conversation={id:crypto.randomUUID(),scopeKey,characterId,mode:worldId?"world":"daily",...(worldId?{worldId}:{}),createdAt:now,updatedAt:now};
    await db.conversations.add(created);
    return created;
  });
}
export async function resolveApi(c: Conversation) {
  const character = await db.characters.get(c.characterId);
  const id = c.apiConfigId || character?.apiConfigId;
  const config = id
    ? await db.apiConfigs.get(id)
    : (await reconcileApiDefault()).config;
  if (!config?.enabled)
    throw Error(
      "没有可用 API，或指定配置已删除/停用。请前往设置 → AI / API 设置，或更改当前配置。",
    );
  const credential = await db.apiCredentials.get(config.id);
  if (!credential?.apiKey)
    throw Error("API 缺少凭据，请前往设置 → AI / API 设置。");
  if (!usableApi(config, credential.apiKey))
    throw Error("指定 API 配置字段不完整或协议不支持，请前往设置 → AI / API 设置检查。未更改角色或会话绑定。");
  return { config, key: credential.apiKey };
}
const recentRequests: number[] = [];
export interface ExpectedPath { timelineId?: string; epoch: number }
export async function sendMessage(
  id: string,
  text: string,
  signal?: AbortSignal,
  retry = false,
  onSaved?: (path:ExpectedPath) => Promise<void>,
  expectedPath?: ExpectedPath,
  images: string[] = [],
  replyTo?: MessageQuote,
) {
  attachmentIds({attachments:images.map(assetId=>({assetId}))});
  if(images.length&&!retry){const c=await db.conversations.get(id);if(!c)throw Error("会话已删除。");assertImageProvider((await resolveApi(c)).config);}
  if (!retry && ((!text.trim()&&!images.length)))
    throw Error("请输入消息或添加图片。");
  return generate(id, { text, retry, onSaved, expectedPath, images, replyTo }, signal);
}
/** Save to the same immutable active path, without starting a model request. */
export async function queueUserMessage(id:string,text:string,expectedPath?:ExpectedPath,images:string[]=[],replyTo?:MessageQuote) {
  attachmentIds({attachments:images.map(assetId=>({assetId}))});
  if((!text.trim()&&!images.length))throw Error("请输入消息或添加图片。");
  const total=measureChatPhase('save-total'),wait=measureChatPhase('save-wait');
  let published:ReturnType<typeof measureChatPhase>;
  await db.transaction("rw",[...timelineTables(),db.assets],async tx=>{
    wait?.();let stage=measureChatPhase('save-initialization');
    const c=await db.conversations.get(id);
    if(!c)throw Error("会话已删除。");
    if(!c.chatSettings?.continuousSend)throw Error("连续发送模式已关闭，请重新确认后发送。");
    if(expectedPath&&(c.activeTimelineId!==expectedPath.timelineId||(c.timelineEpoch??0)!==expectedPath.epoch))throw Error("剧情已在其他窗口切换，请确认当前消息后重试。");
    if(c.sendingUntil&&c.sendingUntil>Date.now())throw Error("此会话正在回复中，请稍候。");
    await storeImageReferences(c,images);
    const timeline=await ensureTimelineInTransaction(id);
    // A plain local send only needs the timestamp at the head. Resolving all
    // bodies here duplicates the integrity read in commitTimelineProjection.
    // Quotes still resolve the complete path before validating their source.
    stage?.();stage=measureChatPhase('save-tip');
    let last:Message|undefined;
    if(replyTo){const rows=await activeMessages(id,undefined,true);await assertQuoteForSend(replyTo,(await db.conversations.get(id))!,rows);last=rows.at(-1);}
    else last=await latestTimelineMessage({...c,activeTimelineId:timeline.id},true);
    stage?.();stage=measureChatPhase('save-body');
    await db.messages.add({id:crypto.randomUUID(),conversationId:id,role:"user",content:text.trim(),...(replyTo?{replyTo}:{}),...(images.length?{attachments:images.map(assetId=>({assetId}))}:{}),createdAt:Math.max(Date.now(),(last?.createdAt||0)+1)});
    stage?.();stage=measureChatPhase('save-projection');
    await commitTimelineProjection(id,"append");
    stage?.();stage=measureChatPhase('save-final-write');
    await db.conversations.update(id,{updatedAt:Date.now()});
    stage?.();const nativeCommit=measureChatPhase('save-native-commit');if(nativeCommit)tx.on('complete',()=>{nativeCommit();published=measureChatPhase('save-publication');});
  });
  published?.();total?.();
}
export async function regenerateMessage(
  id: string,
  messageId: string,
  signal?: AbortSignal,
  allowArchive = false,
  expectedPath?: ExpectedPath,
  onSaved?: (path:ExpectedPath) => Promise<void>,
) {
  return generate(id, { messageId, allowArchive, expectedPath, onSaved }, signal);
}
async function storeImageReferences(c:Conversation,images:string[]){
  if(!images.length)return;
  await attachmentImages(db,{attachments:images.map(assetId=>({assetId}))});
  const drafts={...c.imageDrafts};delete drafts[c.activeTimelineId||''];
  await db.conversations.update(c.id,{imageDrafts:drafts});
}
export async function continueMessage(id:string,messageId:string,signal?:AbortSignal,expectedPath?:ExpectedPath,onSaved?:(path:ExpectedPath)=>Promise<void>){
 return generate(id,{messageId,continuation:true,expectedPath,onSaved},signal);
}
interface GenerateOptions {
  continuation?:boolean;
  replyTo?: MessageQuote;
  images?: string[];
  expectedPath?: ExpectedPath;
  text?: string;
  retry?: boolean;
  onSaved?: (path:ExpectedPath) => Promise<void>;
  messageId?: string;
  allowArchive?: boolean;
}
async function generate(
  id: string,
  options: GenerateOptions,
  signal?: AbortSignal,
) {
  const now = Date.now();
  while (recentRequests.length && recentRequests[0] < now - 60000)
    recentRequests.shift();
  if (recentRequests.length >= 20)
    throw Error("本浏览器请求过于频繁，请稍后再试（每分钟最多 20 次）。");
  recentRequests.push(now);
  const token = crypto.randomUUID();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const timeout = setTimeout(abort, 60000);
  let target:Message|undefined;
  let interruption:import("./chatCompletion").ReplyInterruption|undefined;
  let reply = "";
  let acquired = false;
  let release = () => {};
  try {
    const c = await db.transaction(
      "rw",
      [...timelineTables(),db.assets],
      async () => {
        const c = await db.conversations.get(id);
        if (!c) throw Error("会话已删除。");
        if(options.expectedPath&&(c.activeTimelineId!==options.expectedPath.timelineId||(c.timelineEpoch??0)!==options.expectedPath.epoch))throw Error("剧情已在其他窗口切换，请确认当前消息后重试。");
        if (c.sendingUntil && c.sendingUntil > Date.now())
          throw Error("此会话正在回复中，请稍候。");
        if(!options.retry&&!options.messageId)await storeImageReferences(c,options.images||[]);
        const timeline=await ensureTimelineInTransaction(id);
        const tip=await latestTimelineMessage({...c,activeTimelineId:timeline.id},true);
        const tipOnly=!options.replyTo&&(!options.messageId||tip?.id===options.messageId);
        const rows = tipOnly?(tip?[tip]:[]):await activeMessages(id,undefined,true);
        const last = rows.at(-1);
        if(!options.retry&&!options.messageId&&options.replyTo)await assertQuoteForSend(options.replyTo,(await db.conversations.get(id))!,rows);
        if (options.messageId) {
          const index = rows.findIndex(
            (m) => m.id === options.messageId && m.role === "assistant",
          );
          if (index < 0) throw Error("目标 AI 回复不在当前有效路径。");
          if(options.continuation){
            target=rows[index];
            if(c.mode!=='daily'||index!==rows.length-1||!validInterruption(target.replyInterruption)||target.bubbleDeletion||target.userEdited)throw Error('仅可续接当前日常聊天末尾未编辑、未删除的中断回复。');
          }
          if (index < rows.length - 1 && !options.allowArchive)
            throw Error("重新生成历史回复前请确认归档后续剧情。");
        } else {
          if (options.retry && last?.role !== "user")
            throw Error("没有可重试的用户消息。");
          if (!options.retry)
            await db.messages.add({
              id: crypto.randomUUID(),
              conversationId: id,
              role: "user",
              content: options.text!.trim(),
              ...(options.replyTo?{replyTo:options.replyTo}:{}),
              ...(options.images?.length?{attachments:options.images.map(assetId=>({assetId}))}:{}),
              createdAt: Math.max(Date.now(), (last?.createdAt || 0) + 1),
            });
        }
        if(!options.messageId && !options.retry)await commitTimelineProjection(id,"append");
        await db.conversations.update(id, {
          sendingToken: token,
          sendingUntil: Date.now() + 90000,
          updatedAt: Date.now(),
        });
        return (await db.conversations.get(id))!;
      },
    );
    acquired = true;
    release = registerGeneration(id, abort, token);
    await options.onSaved?.({timelineId:c.activeTimelineId,epoch:c.timelineEpoch??0});
    const { config, key } = await resolveApi(c);
    const context = await buildContext(c, options.messageId,options.continuation&&target?{purpose:'continuation',continuation:target,currentInput:'请从原回复断点继续，仅输出后续内容。'}:{});
    if (
      controller.signal.aborted ||
      (await db.conversations.get(id))?.sendingToken !== token
    )
      throw Error("请求已取消，原消息和版本已保留。");
    const result=c.mode==='daily'?await requestChatReply(config,key,context,controller.signal):{text:await requestReply(config,key,context,controller.signal),interruption:undefined};
    interruption=result.interruption;
    const parsed=options.continuation?{text:stripLeakedTimeMarkers(result.text),heartVoice:target?.heartVoice}:parseHeartVoice(result.text);
    parsed.text=stripLeakedTimeMarkers(parsed.text);
    // 模型写进正文里的内部内容（指令复述、语气/状态分析、没进标签的
    // 心声、纯小标题、图片占位）在这里删掉，只删不改写对话正文；
    // 只作用于新生成的回复，不动历史、不动用户消息。续接只是原文的
    // 后续片段，不动，避免误伤正在引用中的半句。
    if(!options.continuation)parsed.text=stripLeakedReplySections(parsed.text,(await db.characters.get(c.characterId))?.name);
    // “禁用动作描写”打开时，去掉模型包在整段回复外面的成对引号；
    // 续接只是原文的后续片段，不动，避免误伤正在引用中的半句。
    if(c.chatSettings?.disableActionDescription===true&&!options.continuation)parsed.text=stripWrappingQuotes(parsed.text);
    reply=options.continuation&&target?appendContinuation(target.content,parsed.text):parsed.text;
    const heartVoice=parsed.heartVoice;
    if(!reply.trim())throw Error('AI 本次未返回有效角色回复，已忽略不完整心声；可重试生成。');
    const preserveTimeout=interruption==='timeout'&&!signal?.aborted;
    if (controller.signal.aborted&&!preserveTimeout)
      throw Error("请求已取消，原消息和版本已保留。");
    const committed=await db.transaction("rw", messageTables(), async () => {
      const current = await db.conversations.get(id);
      if (
        !current ||
        current.sendingToken !== token ||
        current.activeTimelineId !== c.activeTimelineId || current.timelineEpoch !== c.timelineEpoch ||
        (controller.signal.aborted&&!preserveTimeout)
      )
        return;
      const tip=await latestTimelineMessage(current,true);
      const replaceTip=options.messageId&&tip?.id===options.messageId?await prepareTimelineTipReplacement(id,options.messageId):undefined;
      const rows = options.messageId&&!replaceTip?await activeMessages(id,undefined,true):tip?[tip]:[];
      let savedMessageId:string;
      if (options.messageId) {
        savedMessageId=options.messageId;
        const index = rows.findIndex(
          (m) => m.id === options.messageId && m.role === "assistant",
        );
        if (index < 0) return;
        const m = rows[index];
        if(options.continuation&&(!target||m.content!==target.content||m.activeVariantId!==target.activeVariantId||m.bubbleDeletion||m.userEdited||index!==rows.length-1))throw Error('回复或分支已变化，续接未覆盖原文。');
        if (index < rows.length - 1) {
          if (!options.allowArchive)
            throw Error("后续剧情已变化，请重新确认。");
          await snapshotPath(id, "regenerate");
          for (const later of rows.slice(index + 1))
            await db.messages.update(later.id, { archived: true });
        }
        await ensureVariant(m);
        await addGeneratedVariant(m, reply,interruption,heartVoice);
      } else {
        const last = rows.at(-1);
        const m = {
          id: crypto.randomUUID(),
          conversationId: id,
          role: "assistant" as const,
          content: reply,
          createdAt: Math.max(Date.now(), (last?.createdAt || 0) + 1),
        };
        savedMessageId=m.id;
        await db.messages.add(m);
        await addGeneratedVariant(m, reply,interruption,heartVoice);
      }
      const nextPath=replaceTip?await replaceTip():await commitTimelineProjection(id,options.messageId?"regenerate":"append");
      // Continuation changes only the assistant version. Carry an unsent image
      // draft onto that new projection without consuming it or changing its source.
      const draft=current.imageDrafts?.[current.activeTimelineId||''];
      if(options.continuation&&draft&&nextPath.id!==current.activeTimelineId)await db.conversations.update(id,{imageDrafts:{...current.imageDrafts,[nextPath.id]:draft}});
      await db.conversations.update(id, { updatedAt: Date.now() });
      const savedMessage=await db.messages.get(savedMessageId);
      return savedMessage?{conversation:current,message:savedMessage}:undefined;
    });
    if(committed&&!interruption)publishSavedChatMessage(committed.conversation,committed.message);
    if(!committed)throw Error("当前剧情已变化，回复未写入其他会话或分支。原消息和版本保留。");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
    release();
    if (acquired)
      await db.transaction("rw", db.conversations, async () => {
        const c = await db.conversations.get(id);
        if (c?.sendingToken === token)
          await db.conversations.update(id, {
            sendingToken: undefined,
            sendingUntil: undefined,
          });
      });
  }
  // A due reminder is acknowledged only when the successful reply actually mentions it.
  // Never consume a reminder after a failed or interrupted generation.
  if(!interruption&&!options.messageId)void (async()=>{
   const {getMemoryScope}=await import('./memoryStore');
   const {dueTimeMemories,acknowledgeTimeMemory,nextOccurrence}=await import('./smartTimeMemory');
   const scope=await getMemoryScope(id);
   for(const item of await dueTimeMemories(scope)){
    if((item.method==='role'||item.method==='both')&&reply.includes(item.title))await acknowledgeTimeMemory(scope,item.id,nextOccurrence(item));
   }
  })().catch(()=>{});
  // Detached from views and from normal reply completion. No auto retry on failure.
  if(!options.messageId&&!interruption)void import('./memorySummary').then(m=>m.tryAutoSummary(id)).catch(()=>{});
  return {interruption};
}
async function purgeRecords(id: string) {
  cancelGeneration(id);
  await db.pathNodes.where("conversationId").equals(id).delete();
  await db.timelines.where("conversationId").equals(id).delete();
  await db.messages.where("conversationId").equals(id).delete();
  await db.messageVariants.where("conversationId").equals(id).delete();
  await db.messageRevisions.where("conversationId").equals(id).delete();
  await db.conversationSnapshots.where("conversationId").equals(id).delete();
}
export async function deleteConversation(id: string) {
  await db.transaction("rw", messageTables(), async () => {
    await purgeRecords(id);
    await db.conversations.delete(id);
  });
}
export async function deleteWorld(id: string) {
  await db.transaction(
    "rw",
    [db.worlds, db.worldProfiles, db.storySessions, db.storyNodes, db.themes, ...messageTables()],
    async () => {
      const conversations = await db.conversations
        .where("worldId")
        .equals(id)
        .toArray();
      for (const c of conversations) await purgeRecords(c.id);
      await db.conversations.where("worldId").equals(id).delete();
      await db.worldProfiles.where("worldId").equals(id).delete();
      await db.storyNodes.where('worldId').equals(id).delete();
      await db.storySessions.where('worldId').equals(id).delete();
      for(const theme of await db.themes.toArray())if(theme.userIdentities?.[`world:${id}`]){
        const identities={...theme.userIdentities};delete identities[`world:${id}`];
        await db.themes.update(theme.id,{userIdentities:identities});
      }
      await db.worlds.delete(id);
    },
  );
}
export async function deleteCharacter(id: string) {
  await db.transaction(
    "rw",
    [db.characters, db.worldProfiles, ...messageTables()],
    async () => {
      const conversations = await db.conversations
        .where("characterId")
        .equals(id)
        .toArray();
      for (const c of conversations) await purgeRecords(c.id);
      await db.conversations.where("characterId").equals(id).delete();
      await db.worldProfiles.where("characterId").equals(id).delete();
      await db.characters.delete(id);
    },
  );
}
