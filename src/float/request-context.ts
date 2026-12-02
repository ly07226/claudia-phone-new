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
export function buildFloatRequestContext(input: AssemblerInput): ContextMessage[] {
  if (!input.preset) throw new Error('Prompt preset required');
  return toClaudiaRequest(assemblePromptPayload(input));
}

/** Resolve verified memory before assembly; callers cannot supply stale prompt memory. */
export async function buildRequestWithVerifiedMemory(
  input: Omit<AssemblerInput, 'coreMemories' | 'longTermMemories'>,
  conversation: import('../chatTypes').Conversation,
  path: import('../chatTypes').Message[],
  config: import('./memory-types').MemoryConfig,
  queryEmbedding?: import('./memory-service').RecallSource['queryEmbedding'],
): Promise<ContextMessage[]> {
  const { recallVerifiedMemories } = await import('./verified-memory-recall');
  const { core, long } = await recallVerifiedMemories(conversation, path, config, queryEmbedding);
  const coreMemories = core.map(entry => entry.content).join("\n");
  const longTermMemories = long.map(entry => entry.content).join("\n");
  return buildFloatRequestContext({ ...input, coreMemories, longTermMemories });
}
