import {db} from './store';
import {normalizeEntry,type Lorebook,type LoreEntry} from './loreTypes';
import type {Conversation,Message,ContextMessage} from './chatTypes';
import type {RegexHits} from './loreRegex';
import {isWorldBookEntryActivated,inspectWorldBookEntry} from './promptAssembler';
import {selectWorldBooks} from './worldBookBinding';
import {loadBindingConfig} from './worldBookBindingStorage';
export interface LoreMessageRef { id: string; role: "user" | "assistant" }
export type LoreSkipReason = "injected" | "book-disabled" | "entry-disabled" | "compatibility-paused" | "no-user-message" | "regex-error" | "primary-miss" | "secondary-miss" | "probability" | "context-budget" | "book-budget" | "prompt-disabled";
export interface LoreDiagnostic {
  entryId: string;
  lorebookId: string;
  triggerMode: "constant" | "instant" | "history";
  scanAssistant: boolean | null;
  scannedMessageCount: number;
  matchedMessages: LoreMessageRef[];
  crossMessageMatch: boolean;
  attribution: "first-match-per-key" | "unavailable";
  outcome: "injected" | "skipped";
  completeness: "full" | "partial" | "omitted";
  reason: LoreSkipReason;
}

/** Compatibility API for non-chat consumers. Activation is owned by the native preset runtime. */
export function loreScanMessages(_e:LoreEntry,_b:Lorebook,h:Message[]){return h.slice(-10);}
export function entryActive(e:LoreEntry,b:Lorebook,h:Message[],random:()=>number=Math.random,_regex?:RegexHits){return b.enabled&&isWorldBookEntryActivated(e,h.slice(-10).map(m=>m.content).join('\n'),random);}
/** Kept for existing callers; complete activated source is never ranked or cropped. */
export function retrieveLorePassages(content:string,_history:Message[],_budget:number){return content;}
export interface LoreCandidate {entry:LoreEntry;book:Lorebook}
export function planLore(candidates:LoreCandidate[],history:Message[],_remainingBudget?:number,random:()=>number=Math.random,_regex:Record<string,RegexHits>={}){
 const entries:LoreEntry[]=[],diagnostics:LoreDiagnostic[]=[];
 for(const {entry,book} of [...candidates].sort((a,b)=>b.entry.priority-a.entry.priority)){
  const reason=book.enabled?inspectWorldBookEntry(entry,history.slice(-10).map(m=>m.content).join('\n'),random):'book-disabled';
  const active=reason==='injected';
  if(active)entries.push(entry);
  diagnostics.push({entryId:entry.id,lorebookId:book.id,triggerMode:entry.constant?'constant':'history',scanAssistant:entry.constant?null:true,scannedMessageCount:entry.constant?0:Math.min(10,history.length),matchedMessages:[],crossMessageMatch:false,attribution:'unavailable',outcome:active?'injected':'skipped',completeness:active?'full':'omitted',reason});
 }
 return {entries,activated:entries.map(e=>e.id),diagnostics,regexErrors:{} as Record<string,string>};
}
export function injectLore(
  system: string,
  history: ContextMessage[],
  entries: LoreEntry[],
): ContextMessage[] {
  const sorted = entries.map(normalizeEntry);
  const own = (e: LoreEntry): ContextMessage => ({
    role: e.role!,
    content: e.content,
  });
  // Preserve legacy default System profile placement inside the first system message.
  const profileEntries = sorted.filter(
    (e) =>
      e.insertionPosition === "before-profile" ||
      e.insertionPosition === "after-profile",
  );
  const splitProfile = profileEntries.some((e) => e.role !== "system");
  const before = profileEntries.filter(
    (e) => e.insertionPosition === "before-profile",
  );
  const after = profileEntries.filter(
    (e) => e.insertionPosition === "after-profile",
  );
  const prefix: ContextMessage[] = splitProfile
    ? [
        { role: "system", content: "以下是当前会话的角色与设定资料。" },
        ...before.map(own),
        { role: "system", content: system },
        ...after.map(own),
      ]
    : [
        {
          role: "system",
          content: [
            ...before.map((e) => e.content),
            system,
            ...after.map((e) => e.content),
          ].join("\n\n"),
        },
      ];
  const slots: Array<ContextMessage[]> = Array.from(
    { length: history.length + 1 },
    () => [],
  );
  for (const e of sorted) {
    if (
      e.insertionPosition === "before-profile" ||
      e.insertionPosition === "after-profile"
    ) {
      continue;
    }
    const index =
      e.insertionPosition === "after-conversation"
        ? history.length
        : e.insertionPosition === "at-depth"
          ? Math.max(0, history.length - e.insertionDepth!)
          : 0;
    slots[index].push(own(e));
  }
  return [
    ...prefix,
    ...slots.flatMap((slot, i) =>
      i < history.length ? [...slot, history[i]] : slot,
    ),
  ];
}

export async function loreForConversation(c:Conversation,history:Message[],remainingBudget?:number,random:()=>number=Math.random){
 const all=await db.lorebooks.toArray();
 // Same binding-based selection as the chat path: resolved slot ids win;
 // with no binding configured, legacy scope (global + conversation world).
 const selection=selectWorldBooks(all,{characterId:c.characterId,appId:'chat',mode:c.mode,worldId:c.worldId,bindings:loadBindingConfig(db.name)});
 const books=selection.selected;
 const rows=books.length?await db.loreEntries.where('lorebookId').anyOf(books.map(b=>b.id)).toArray():[];
 const candidates=rows.map(entry=>({entry,book:books.find(b=>b.id===entry.lorebookId)!}));
 return {...planLore(candidates,history,remainingBudget,random),skippedBooks:selection.skipped,entryScopes:Object.fromEntries(candidates.map(({entry,book})=>[entry.id,'global' as const]))};
}
