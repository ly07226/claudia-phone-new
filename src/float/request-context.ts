import { assemblePromptPayload, type AssemblerInput, type LLMMessage } from '../../vendor/float/llm-prompt-assembler';
import type { ContextMessage, ContextImage } from '../chatTypes';

/** Preserve Float's message order at the existing Claudia provider boundary. */
export function toClaudiaRequest(messages: readonly LLMMessage[]): ContextMessage[] {
  return messages.map(message => {
    if (message.role === 'tool' || message.toolCalls?.length || message.toolCallId || message.reasoning || message.openRouterReasoningDetails?.length) {
      throw new Error('Request contains unsupported native tool or reasoning history');
    }
    if (typeof message.content === 'string') return {role: message.role, content: message.content};
    const images: ContextImage[] = [];
    const text: string[] = [];
    let seenImage = false;
    for (const part of message.content) {
      if (part.type === 'text') {
        if (seenImage && part.text) throw new Error('Interleaved media cannot be represented by Claudia context');
        text.push(part.text);
      } else {
        const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(part.image_url.url);
        if (!match) throw new Error('Unsupported image URL');
        seenImage = true;
        images.push({mimeType: match[1] as ContextImage['mimeType'], data: part.image_url.url});
      }
    }
    return {role: message.role, content: text.join(''), ...(images.length ? {images} : {})};
  });
}

/** No legacy prompt assembly or fallback is performed at this boundary. */
export function buildFloatRequestContext(input: AssemblerInput, onAssembled?:(messages:LLMMessage[])=>void): ContextMessage[] {
  if (!input.preset) throw new Error('Prompt preset required');
  const assembled=assemblePromptPayload(input);
  onAssembled?.(assembled);
  return toClaudiaRequest(assembled);
}

/** Read the host's existing selector once; only project its result into Float slots.
 * No new recall policy, database schema or second prompt assembler is involved.
 */
export async function buildRequestWithVerifiedMemory(
  input: Omit<AssemblerInput, 'coreMemories' | 'longTermMemories'>,
  conversation: import('../chatTypes').Conversation,
  path: import('../chatTypes').Message[],
  remainingChars: number,
  onBuilt?: (sources: import('../chatRequestDiagnostics').SourceInput[], memory: import('../memoryContext').MemoryContextTrace | null) => void,
): Promise<ContextMessage[]> {
  const {memoryContext,lastMemoryContextTrace,traceMemoryProjection} = await import('../memoryContext');
  let parts:import('../memoryContext').MemoryMarkerParts={core:'',long:'',boundary:'',coreCount:0,longCount:0};
  await memoryContext(conversation,path,remainingChars,value=>{parts=value;});
  return buildFloatRequestContext({...input,coreMemories:parts.core,longTermMemories:parts.long},assembled=>{
  const markers=new Set(assembled.flatMap(m=>(m._debugMeta?.marker??'').split(' + ')));
  const core=markers.has('memoryCore'),long=markers.has('memoryLongTerm');
  // The host's existing data-only boundary applies only to emitted memory data.
  // Escaped JSON comes from the selector; no raw memory becomes prompt syntax.
  const first=assembled.find(m=>(m._debugMeta?.marker??'').split(' + ').some(id=>id==='memoryCore'||id==='memoryLongTerm'));
  if(first&&typeof first.content==='string')first.content=parts.boundary+first.content;
  const trace=lastMemoryContextTrace(conversation.id);
  const projected=trace?{...trace,status:!core&&!long&&trace.status==='injected'?'empty' as const:trace.status,selected:(core?parts.coreCount:0)+(long?parts.longCount+(trace.injectedMagnetic??0):0),injectedCoreOrLong:(core?parts.coreCount:0)+(long?parts.longCount:0),injectedMagnetic:long?trace.injectedMagnetic:0,injectedReceipts:long?trace.injectedReceipts:0,injectedDigests:long?trace.injectedDigests:0}:null;
  if(projected)traceMemoryProjection(conversation.id,projected);
  const sources:import('../chatRequestDiagnostics').SourceInput[]=[];
  // Source signals describe source data, not cache-coalesced messages containing
  // several different sources. Marker metadata decides what was actually emitted.
  if(markers.has('charDescription'))sources.push({source:'persona',text:input.character.persona,role:'system'});
  if(markers.has('charPersonality')&&input.character.personality)sources.push({source:'persona',text:input.character.personality,role:'system'});
  const memoryText=(core?parts.core:'')+(long?parts.long:'');
  if(memoryText)sources.push({source:'memory',text:memoryText,role:'system'});
  if([...markers].some(id=>id.startsWith('History ['))){
    for(const m of input.history)if(m.role!=='tool')sources.push({source:'history',text:m.content,role:m.role});
  }
  for(const book of input.worldBooks)for(const entry of book.entries??[]){
    const emitted=entry.position===0?markers.has('worldInfoBefore'):entry.position===1?markers.has('worldInfoAfter'):assembled.some(m=>m._debugMeta?.marker?.includes(`WB: ${entry.key}`));
    if(!entry.disable&&emitted)sources.push({source:'lore',text:entry.content,role:entry.position===4?(entry.role===1?'user':entry.role===2?'assistant':'system'):'system'});
  }
  onBuilt?.(sources,projected);
  });
}
