import {db} from '../store';
import {activeMessages} from '../messagePath';
import {visibleMessage} from '../messageBubbles';
import {quotedMessage} from '../messageReferences';
import {attachmentImages,imageLimits} from '../imageAttachments';
import {stripLeakedTimeMarkers} from '../timeMarkerSanitizer';
import {contextLimits} from '../chatContext';
import {loreForConversation} from '../loreEngine';
import {recordLoreTrace} from '../loreDiagnostics';
import type {Conversation} from '../chatTypes';
import {toFloatCharacter,toFloatRichHistory} from './data-adapter';
import {toFloatBooks,toFloatIdentity} from './prompt-data-adapter';
import {resolveChatPreset} from './preset-management';
import {DEFAULT_MEMORY_CONFIG} from './memory-types';
import {buildRequestWithVerifiedMemory} from './request-context';

export async function buildLiveChatContext(conversation:Conversation,beforeMessageId?:string){
  // Normalize the legacy empty Daily world ID only for the read boundary.
  if(conversation.mode==='daily'&&conversation.worldId==='')conversation={...conversation,worldId:undefined};
  const c=await db.characters.get(conversation.characterId);
  if(!c)throw Error('角色已不存在。');
  let persona=c.persona;
  if(conversation.mode==='world'){
    const id=conversation.worldId;
    if(!id)throw Error('世界会话缺少世界。');
    const [w,p]=await Promise.all([db.worlds.get(id),db.worldProfiles.where('[worldId+characterId]').equals([id,c.id]).first()]);
    if(!w||!p)throw Error('世界或角色关联已不存在。');
    persona += `\n世界：${w.name}\n简介：${w.description}\n规则：${w.rules||''}\n背景：${w.background||''}\n本世界角色设定：${p.setting}`;
  }else if(conversation.worldId)throw Error('日常会话关联异常。');
  const path=await activeMessages(conversation.id,beforeMessageId,true);
  let lastReply=-1;
  for(let i=path.length-1;i>=0;i--)if(path[i].role==='assistant'){lastReply=i;break;}
  const pending=path.length-lastReply-1;
  const rows=path.slice(-Math.max(30,pending)).map(visibleMessage).map(m=>({...m,content:m.role==='assistant'?stripLeakedTimeMarkers(m.content):m.content}));
  const index=new Map(path.map(m=>[m.id,m]));
  let imageChars=0;
  const history=await toFloatRichHistory(rows,{
    validQuote:m=>{const q=index.get(m.id)?.replyTo;return !!q&&!!quotedMessage(q,path,conversation,index);},
    image:async assetId=>{const [image]=await attachmentImages(db,{attachments:[{assetId}]});imageChars+=image.data.length;if(imageChars>imageLimits.requestChars)throw Error('当前上下文图片超过请求上限。');return image.data;},
  });
  const theme=await db.themes.get('global');
  const scope=conversation.mode==='world'?`world:${conversation.worldId}`:'daily';
  const identity=theme?.userIdentities?.[scope];
  const lore=await loreForConversation(conversation,rows);
  recordLoreTrace(conversation,lore.diagnostics,lore.skippedBooks);
  const books=await db.lorebooks.bulkGet([...new Set(lore.entries.map(entry=>entry.lorebookId))]);
  const worldBooks=toFloatBooks(books.filter((book):book is NonNullable<typeof book>=>!!book),lore.entries);
  const context=await buildRequestWithVerifiedMemory({character:toFloatCharacter({...c,persona},{createdAt:conversation.createdAt,updatedAt:conversation.updatedAt}),history,preset:resolveChatPreset(db.name,conversation.chatSettings?.promptPresetId),worldBooks,activateAllWorldBooks:true,worldBookActivationContext:rows.slice(-10).map(m=>m.content).join("\n"),regexes:[],appId:'chat',userIdentity:identity?toFloatIdentity(scope,identity):undefined,userName:identity?.name||'你',enableVision:true,timeAware:!!conversation.chatSettings?.followRealTime},conversation,path,DEFAULT_MEMORY_CONFIG);
  if(context.filter(m=>m.role==='system').reduce((n,m)=>n+m.content.length,0)>contextLimits.systemChars)
    throw Error('角色、预设与世界设定合计超过24000字符安全上限；未发出请求，原文仍保留。');
  if(context.filter(m=>m.role!=='system').reduce((n,m)=>n+m.content.length,0)>contextLimits.historyChars)
    throw Error('聊天及引用内容超过24000字符安全上限；未发出请求，原文仍保留。');
  return context;
}
