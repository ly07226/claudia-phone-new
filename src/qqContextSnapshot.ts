import {normalizeEntry} from './loreTypes';
import {db} from './store';
import type {Character} from './store';
import {buildContext} from './chatContext';
import {stripLeakedReplySections} from './replyLeakCleanup';
import {activeMessages} from './messagePath';
import {getMemoryScope,memoryContextSnapshot} from './memoryStore';
import {summaryVerifier} from './summarySourceFingerprint';
import {buildUserPersonaText} from './promptAssembler';
import {selectWorldBooks} from './worldBookScope';
import type {UserIdentity} from './userIdentity';
import {validContext,validContextData,type QqContextData,type QqMemoryDocument} from '../supabase/functions/_shared/qqContext.mjs';

/**
 * The explicit QQ persona block, read straight from the character card —
 * never via preset markers. Same wording as the chat markers
 * (charDescription: `You are {name}\n{persona}`, charPersonality:
 * speakingStyle), plus the user persona, so QQ answers as this character
 * even when the preset disables those markers.
 */
export function buildQqPersonaText(character:Character,identity?:UserIdentity|null):{text:string;summary:string}{
 const persona=(character.persona??'').trim();
 const lines=[`You are ${character.name}.\n${persona}`.trim()];
 if(character.speakingStyle?.trim())lines.push(`说话风格：${character.speakingStyle.trim()}`);
 const user=buildUserPersonaText(identity,identity?.name||'你').trim();
 if(user)lines.push(user);
 const text=lines.join('\n');
 const summary=persona?`${character.name}：${persona.slice(0,40)}${persona.length>40?'…':''}`:`${character.name}：未填人设`;
 return {text,summary};
}

/** Load the explicit persona for a Daily conversation's character. */
export async function loadQqPersonaForConversation(conversationId:string):Promise<{text:string;summary:string;characterName:string}>{
 const c=await db.conversations.get(conversationId);
 if(!c||c.mode!=='daily'||c.worldId)throw Error('QQ 仅同步对应角色的日常聊天');
 const character=await db.characters.get(c.characterId);
 if(!character)throw Error('角色已不存在。');
 const theme=await db.themes.get('global');
 return {...buildQqPersonaText(character,theme?.userIdentities?.['daily']),characterName:character.name};
}

/** Reuse the real Daily prompt and existing source verification, never chat/model APIs. */
export async function buildQqSnapshot(conversationId:string){
 const c=await db.conversations.get(conversationId);
 if(!c||c.mode!=='daily'||c.worldId)throw Error('QQ 仅同步对应角色的日常聊天');
 const character=await db.characters.get(c.characterId);
 if(!character)throw Error('角色已不存在。');
 const theme=await db.themes.get('global');
 const persona=buildQqPersonaText(character,theme?.userIdentities?.['daily']);
 const context=await buildContext(c,undefined,{externalLore:true,externalMemory:true});
 // Image bytes never leave via this text-only integration; retain their message text.
 // buildContext 组装历史时已经清过一遍，这里再清一次快照里的助手消息：
 // 快照是云端请求的唯一历史来源，泄漏段落不能进 QQ。
 const messages=context.map(m=>({role:m.role,content:(m.role==='assistant'?stripLeakedReplySections(m.content,character.name):m.content)+(m.images?.length?'\n[本条含图片：图片仍保存在小手机，QQ 文本通道未传输图片内容]':'')}));
 // Explicit persona in the message list too: when the preset disables the
 // charDescription / charPersonality markers, the assembled context has no
 // system message carrying the persona at all. Prepending it here keeps
 // the snapshot valid and the persona present regardless of markers.
 // When the markers are on, the description is already in a system block
 // and nothing is added, so incremental patches keep working.
 const personaFirstLine=persona.text.split('\n')[0];
 if(personaFirstLine&&!messages.some(m=>m.role==='system'&&m.content.includes(personaFirstLine))){
  messages.unshift({role:'system',content:persona.text});
 } const path=await activeMessages(c.id,undefined,true);
 const memory=await memoryContextSnapshot(await getMemoryScope(c.id));
 const verify=summaryVerifier(path),valid=new Set<string>();
 for(const receipt of memory.receipts)if(['verified','legacy-verified'].includes(await verify(receipt)))valid.add(receipt.id);
 const ordered=memory.receipts.filter(r=>r.shortSummary?.trim());
 const documents:QqMemoryDocument[]=memory.entries.filter(e=>{
  if(e.source!=='auto')return true;
  if(!e.sourceReceiptId||!valid.has(e.sourceReceiptId))return false;
  const i=ordered.findIndex(r=>r.id===e.sourceReceiptId);
  return e.kind!=='core'||i<4||(i+1)%5!==0||ordered.slice(i-4,i+1).every(r=>valid.has(r.id));
 }).map(e=>({id:'memory:'+e.id,kind:e.kind,content:e.content,type:e.type,source:e.source,updatedAt:e.updatedAt,sourceReceiptId:e.sourceReceiptId}));
 for(const receipt of memory.shortReceipts)if(valid.has(receipt.id)&&receipt.shortSummary?.trim())documents.push({id:'summary:'+receipt.id,kind:'summary',content:receipt.shortSummary,source:'auto',updatedAt:receipt.createdAt,sourceReceiptId:receipt.id});
 // Universal selection, same as chat: QQ is a Daily conversation, so only
 // global books are in scope — no per-character or per-app binding.
 const allBooks=await db.lorebooks.toArray();
 const {selected:boundBooks}=selectWorldBooks(allBooks,{mode:'daily'});
 for(const book of boundBooks)for(const raw of await db.loreEntries.where('lorebookId').equals(book.id).toArray()){
  if(!raw.enabled)continue;
  const entry=normalizeEntry(raw);
  documents.push({id:'lore:'+book.id+':'+entry.id,kind:'lore',content:JSON.stringify({book:{...book,rawMetadata:undefined},entry:{...entry,rawMetadata:undefined}})});
 }
 documents.sort((a,b)=>a.id.localeCompare(b.id));
 const data:QqContextData={conversationId:c.id,characterId:c.characterId,timelineId:c.activeTimelineId??'',epoch:c.timelineEpoch??0,persona:persona.text,personaSummary:persona.summary,documents,
  includedQqReplyIds:path.slice(-30).flatMap(m=>{const id=/^qq:reply:([0-9a-f-]{36})(?::timeline:.*)?$/i.exec(m.id)?.[1];return id&&messages.some(x=>x.role===m.role&&x.content===m.content)?[id]:[];}),
  includedQqIds:path.slice(-30).flatMap(m=>{
   const id=/^qq:([0-9a-f-]{36})(?::timeline:.*)?$/i.exec(m.id)?.[1];
   return id&&messages.some(x=>x.role===m.role&&x.content===m.content)?[id]:[];
  })};
 const fresh=await db.conversations.get(c.id);
 const freshCharacter=await db.characters.get(c.characterId);
 if(!fresh||fresh.activeTimelineId!==c.activeTimelineId||(fresh.timelineEpoch??0)!==(c.timelineEpoch??0)||JSON.stringify(fresh.memoryStore)!==JSON.stringify(memory.owner.memoryStore)||JSON.stringify(fresh.memorySummary)!==JSON.stringify(memory.owner.memorySummary))throw Error('QQ 上下文读取期间资料已变化，将自动重试');
 if(!freshCharacter||freshCharacter.persona!==character.persona||(freshCharacter.speakingStyle??'')!==(character.speakingStyle??''))throw Error('QQ 上下文读取期间人设已变化，将自动重试');
 if(!validContext(messages)||!validContextData(data))throw Error('QQ 上下文超出同步容量，旧云端版本保留');
 return {messages,data};
}
