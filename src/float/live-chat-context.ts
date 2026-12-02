import {db} from '../store';
import {activeMessages} from '../messagePath';
import {visibleMessage} from '../messageBubbles';
import {quotedMessage} from '../messageReferences';
import {attachmentImages,imageLimits} from '../imageAttachments';
import {stripLeakedTimeMarkers} from '../timeMarkerSanitizer';
import {contextLimits} from '../chatContext';
import {loreForConversation} from '../loreEngine';
import {loreLimits} from '../loreTypes';
import {recordLoreTrace} from '../loreDiagnostics';
import type {Conversation} from '../chatTypes';
import {toFloatCharacter,toFloatRichHistory} from './data-adapter';
import {toFloatBooks,toFloatIdentity} from './prompt-data-adapter';
import {resolveChatPreset} from './preset-management';
import {realTimeContext} from '../realTimeContext';
import {registerRequestDiagnostics,type SourceInput} from '../chatRequestDiagnostics';
import type {MemoryContextTrace} from '../memoryContext';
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
  const worldBooks=toFloatBooks(books.filter((book):book is NonNullable<typeof book>=>!!book),lore.entries,history.length,true);
  const time=conversation.chatSettings?.followRealTime?realTimeContext(conversation.id,path,Date.now(),undefined,conversation.mode):null;
  let sources:SourceInput[]=[],memory:MemoryContextTrace|null=null;
  const context=await buildRequestWithVerifiedMemory({character:toFloatCharacter({...c,persona},{createdAt:conversation.createdAt,updatedAt:conversation.updatedAt}),history,preset:resolveChatPreset(db.name,conversation.chatSettings?.promptPresetId),worldBooks,activateAllWorldBooks:true,worldBookActivationContext:rows.slice(-10).map(m=>m.content).join("\n"),regexes:[],appId:'chat',userIdentity:identity?toFloatIdentity(scope,identity):undefined,userName:identity?.name||'你',enableVision:true,timeAware:!!conversation.chatSettings?.followRealTime},conversation,path,Math.max(0,contextLimits.systemChars-persona.length-(time?.content.length??0)),(s,m)=>{sources=s;memory=m;});
  if(time){
    if(context[0]?.role==='system')context[0]={...context[0],content:context[0].content+'\n\n'+time.content};
    else context.unshift(time);
    sources.push({source:'time',text:time.content,role:'system'});
  }
  if(context.filter(m=>m.role==='system').reduce((n,m)=>n+m.content.length,0)>contextLimits.systemChars)
    throw Error('角色、预设与世界设定合计超过24000字符安全上限；未发出请求，原文仍保留。');
  if(context.filter(m=>m.role!=='system').reduce((n,m)=>n+m.content.length,0)>contextLimits.historyChars)
    throw Error('聊天及引用内容超过24000字符安全上限；未发出请求，原文仍保留。');
  registerRequestDiagnostics(conversation.mode,context,sources,{lore:lore.diagnostics.map(d=>({trigger:d.triggerMode,outcome:d.outcome,completeness:d.completeness,reason:d.reason,scanned:d.scannedMessageCount,matchedUser:d.matchedMessages.filter(m=>m.role==='user').length,matchedAssistant:d.matchedMessages.filter(m=>m.role==='assistant').length,crossMessage:d.crossMessageMatch})),skippedBooks:{disabled:lore.skippedBooks.filter(b=>b.reason==='book-disabled').length,outOfScope:lore.skippedBooks.filter(b=>b.reason==='out-of-scope').length},history:{available:path.length,included:rows.length},memory:memory??undefined,budget:{systemLimit:contextLimits.systemChars,historyLimit:contextLimits.historyChars,loreAllowance:loreLimits.promptChars,systemUsed:context.filter(m=>m.role==='system').reduce((n,m)=>n+m.content.length,0),historyUsed:context.filter(m=>m.role!=='system').reduce((n,m)=>n+m.content.length,0)}});
  return context;
}
