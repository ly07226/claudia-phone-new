import type { Character } from '../../vendor/float/character-types';
import type { ChatMessage } from '../../vendor/float/chat-message-types';

// Read-only boundary. No database writes or invented character facts.
export interface CharacterSource { id: string; name: string; persona: string; speakingStyle?: string }
export interface MessageSource { id: string; conversationId: string; role: ChatMessage['role']; content: string; createdAt: number; attachments?: {assetId:string}[]; replyTo?: unknown }
export function toFloatCharacter(source: CharacterSource, metadata: {avatar?: string; createdAt: number; updatedAt: number}): Character {
  return { id: source.id, name: source.name, persona: source.persona, personality: source.speakingStyle, avatar: metadata.avatar ?? null, createdAt: new Date(metadata.createdAt).toISOString(), updatedAt: new Date(metadata.updatedAt).toISOString() };
}
export function toFloatTextHistory(messages: readonly MessageSource[]): ChatMessage[] {
  return messages.map((message, order) => {
    // Rich media and quotes need a separate lossless adapter before runtime cutover.
    if (message.attachments?.length || message.replyTo) throw new Error(`Unsupported rich history: ${message.id}`);
    return {id: message.id, sessionId: message.conversationId, role: message.role, content: message.content, createdAt: new Date(message.createdAt).toISOString(), status: 'sent', order};
  });
}

/** The caller must resolve quotes against the active timeline, not the loaded page. */
export interface RichHistorySource extends Omit<MessageSource, 'replyTo'> {
  replyTo?: {messageId:string; role:'user'|'assistant'; part:{kind:'text';text:string}|{kind:'image';assetId:string}};
}
export interface RichHistoryResolver {
  image(assetId:string): Promise<string>;
  validQuote(message:RichHistorySource): boolean;
}
/** Float supports one media URL per history item. Expand attachments at the read boundary. */
export async function toFloatRichHistory(messages:readonly RichHistorySource[], resolver:RichHistoryResolver):Promise<ChatMessage[]> {
  const result:ChatMessage[]=[];
  const used=new Set(messages.map(m=>m.id));
  if(used.size!==messages.length) throw new Error('Duplicate history IDs');
  for(const m of messages){
    const base:ChatMessage={id:m.id,sessionId:m.conversationId,role:m.role,content:m.content,createdAt:new Date(m.createdAt).toISOString(),status:'sent'};
    const q=m.replyTo;
    const assets=(m.attachments??[]).map(a=>a.assetId);
    if(q){
      const valid=resolver.validQuote(m);
      base.mediaType='quote';
      base.mediaData={quoteMessageId:q.messageId,quoteRole:q.role,quotePreview:valid?(q.part.kind==='text'?q.part.text:'图片（引用原消息中的图片）'):'引用不可用：原消息已删除、版本变化或不在当前分支'};
      if(valid&&q.part.kind==='image'){ const assetId=q.part.assetId; if(!messages.some(row=>row.attachments?.some(a=>a.assetId===assetId))) assets.push(assetId); }
    }
    if(base.content||q||!assets.length) result.push(base);
    for(let i=0;i<assets.length;i++){
      const url=await resolver.image(assets[i]);
      if(!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) throw new Error(`Invalid image: ${assets[i]}`);
      const id=`${m.id}:float-image:${i}`;
      if(used.has(id)) throw new Error(`History ID collision: ${id}`);
      used.add(id);
      result.push({...base,id,content:'',mediaType:'media_file',mediaUrl:url,mediaData:{fileType:'image'}});
    }
  }
  return result.map((m,order)=>({...m,order}));
}
