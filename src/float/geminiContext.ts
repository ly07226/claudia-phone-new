import type { ContextMessage } from '../chatTypes';

// Port of Float llm-provider-adapter.ts: splitLeadingSystemMessages and
// compactGeminiContents, adapted to Claudia's text/image message representation.
export function splitLeadingSystemMessages(messages: ContextMessage[]) {
  let leading = 0;
  while (leading < messages.length && messages[leading].role === 'system') leading += 1;
  const systemText = messages.slice(0, leading).map(m => m.content).filter(Boolean).join('\n\n');
  const rest = messages.slice(leading).map(m => m.role === 'system' ? {...m, role: 'user' as const} : m);
  return {systemText, rest};
}
export function compactGeminiContents(messages: ContextMessage[]) {
  const contents: {role: 'user' | 'model'; parts: {text?: string; inlineData?: {mimeType:string;data:string}}[]}[] = [];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    const parts = [...(m.content ? [{text:m.content}] : []), ...(m.images || []).map(i => ({inlineData:{mimeType:i.mimeType,data:i.data.slice(i.data.indexOf(',')+1)}}))];
    const last = contents[contents.length-1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({role,parts});
  }
  return contents;
}
export function buildGeminiContext(messages: ContextMessage[]) {
  const {systemText,rest} = splitLeadingSystemMessages(messages);
  return {...(systemText ? {systemInstruction:{parts:[{text:systemText}]}} : {}),contents:compactGeminiContents(rest)};
}
