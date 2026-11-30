import { db } from "./store";
import { loreLimits, normalizeEntry, type Lorebook, type LoreEntry } from "./loreTypes";
import type { RegexHits } from "./loreRegex";
import type { Conversation, Message, ContextMessage } from "./chatTypes";
export interface LoreMessageRef { id: string; role: "user" | "assistant" }
export type LoreSkipReason = "injected" | "book-disabled" | "entry-disabled" | "compatibility-paused" | "no-user-message" | "regex-error" | "primary-miss" | "secondary-miss" | "probability" | "context-budget" | "book-budget";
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
// Activation and regex cache extracted from Float Android, revision
// f7e31bc3127b62114b1fae584ada70621491a0e5, AGPL-3.0.
// Adapter changes: local entry type and injectable randomness for tests.
type ActivationEntry = { constant: boolean; key: string; use_regex: boolean; useProbability?: boolean; probability?: number };
const ADHOC_REGEX_CACHE_LIMIT = 512;
const adhocRegexCache = new Map<string, RegExp>();

function cachedRegExp(source: string, flags: string): RegExp | null {
    const key = `${flags}\x1f${source}`;
    const cached = adhocRegexCache.get(key);
    if (cached) {
        cached.lastIndex = 0;
        return cached;
    }
    try {
        const compiled = new RegExp(source, flags);
        if (adhocRegexCache.size >= ADHOC_REGEX_CACHE_LIMIT) adhocRegexCache.clear();
        adhocRegexCache.set(key, compiled);
        return compiled;
    } catch {
        return null;
    }
}

export function isWorldBookEntryActivated(entry: ActivationEntry, contextText: string, random: () => number = Math.random): boolean {
    if (entry.constant) return true;

    // Key string is usually comma separated
    const keys = entry.key.split(",").map(k => k.trim()).filter(Boolean);
    if (keys.length === 0) return false;

    let keyMatch = false;
    if (entry.use_regex) {
        keyMatch = keys.some(k => {
            const regex = cachedRegExp(k, "i");
            return regex ? regex.test(contextText) : false;
        });
    } else {
        const lowerCtx = contextText.toLowerCase();
        keyMatch = keys.some(k => lowerCtx.includes(k.toLowerCase()));
    }

    if (!keyMatch) return false;

    // Probability gate: if useProbability is enabled, roll a random check
    if (entry.useProbability && typeof entry.probability === "number" && entry.probability < 100) {
        if (entry.probability <= 0) return false;
        if (random() * 100 >= entry.probability) return false;
    }

    return true;
}

export function loreScanMessages(_raw: LoreEntry, _book: Lorebook, history: Message[]) {
  return history.slice(-10);
}
function assess(raw: LoreEntry, b: Lorebook, h: Message[], random: () => number, _regex?: RegexHits) {
  const e = normalizeEntry(raw);
  const d: LoreDiagnostic = {entryId:e.id,lorebookId:b.id,triggerMode:e.constant?"constant":"history",scanAssistant:e.constant?null:true,scannedMessageCount:0,matchedMessages:[],crossMessageMatch:false,attribution:"unavailable",outcome:"skipped",completeness:"omitted",reason:"primary-miss"};
  const fail = (reason:LoreSkipReason) => ({eligible:false,diagnostic:{...d,reason}});
  if (!b.enabled) return fail("book-disabled");
  if (!e.enabled) return fail("entry-disabled");
  // Legacy import warnings do not disable an otherwise valid upstream entry.
  const messages = e.constant ? [] : loreScanMessages(e,b,h);
  d.scannedMessageCount = messages.length;
  const contextText = messages.map(m => m.content).join("\n");
  const entry: ActivationEntry = {constant:!!e.constant,key:e.primaryKeys.join(","),use_regex:!!e.regex,useProbability:e.useProbability,probability:e.probability};
  if (!isWorldBookEntryActivated(entry,contextText,random)) return fail("primary-miss");
  return {eligible:true,diagnostic:d};
}
export function entryActive(raw:LoreEntry,b:Lorebook,h:Message[],random:()=>number=Math.random,regex?:RegexHits) {
  return assess(raw,b,h,random,regex).eligible;
}
/** Local, deterministic passage retrieval. No API calls or additional credentials. */
export function retrieveLorePassages(content:string,history:Message[],budget:number):string {
  if(content.length<=budget)return content;
  if(budget<=0)return "";
  const query=history.filter(m=>m.role==="user").slice(-3).map(m=>m.content).join(" ").toLowerCase();
  const terms=[...new Set((query.match(/[\p{Script=Han}]{2,4}|[a-z0-9]{3,}/gu)||[]))].slice(0,80);
  // Preserve explicit qualifications with the preceding rule. A sentence like
  // "但是不能替用户决定" must never be selected without its governing rule.
  const chunks:string[]=[];
  for(const paragraph of content.split(/\n{2,}/)){
    // A fitting paragraph is an atomic unit: preserve implicit qualifications,
    // negations and character voice that keyword heuristics cannot recognize.
    if(paragraph.trim().length<=budget){chunks.push(paragraph.trim());continue;}
    const sentences=(paragraph.match(/[^。！？!?；;\n]+[。！？!?；;]?/g)||[paragraph]).map(x=>x.trim()).filter(Boolean);
    const paragraphStart=chunks.length;
    for(const sentence of sentences){
      const dependent=/^(?:但(?:是)?|不过|然而|否则|除非|只有|仅当|前提是|与此同时|同时|另外|并且|而且|因此|所以|即使|哪怕|不得|不能|禁止|切勿|例外|注意[：:]?)/u.test(sentence);
      if(dependent&&chunks.length>paragraphStart){chunks[chunks.length-1]+=sentence;}
      else chunks.push(sentence);
    }
  }
  const ranked=chunks.map((text,index)=>({text,index,score:terms.reduce((n,t)=>n+(text.toLowerCase().includes(t)?1:0),0)}))
    .sort((a,b)=>b.score-a.score||a.index-b.index);
  const chosen:{text:string;index:number}[]=[];let used=0;
  for(const item of ranked){
    const separator=chosen.length?2:0;
    const room=budget-used-separator;
    if(room<=0)break;
    if(item.text.length>room)continue;
    chosen.push(item);used+=item.text.length+separator;
  }
  // A single long unsplittable sentence should not prevent every other entry
  // from being considered. Skip this entry if no complete passage fits.
  return chosen.sort((a,b)=>a.index-b.index).map(x=>x.text).join("\n\n");
}
export interface LoreCandidate {entry:LoreEntry;book:Lorebook}
/** Metadata only. Entry content, keys and chat text are never part of diagnostics. */
export function planLore(candidates:LoreCandidate[],history:Message[],remainingBudget=loreLimits.promptChars,random:()=>number=Math.random,regex:Record<string,RegexHits>={}) {
  // Always-on instructions must be considered before optional keyword lore.
  // They are not constrained by the ordinary 4k-per-book / 8k-total lore budgets.
  // Rotate equally ranked entries across books. Without this, a large first
  // book can consume the entire shared prompt budget before later books run.
  // Constant status and explicit priority still take precedence.
  const ranked=candidates.map(c=>({...c,entry:normalizeEntry(c.entry)})).sort((a,b)=>Number(b.entry.constant)-Number(a.entry.constant) || b.entry.priority-a.entry.priority || a.entry.createdAt-b.entry.createdAt || (a.entry.id<b.entry.id?-1:a.entry.id>b.entry.id?1:0));
  const sorted:typeof ranked=[];
  for(let i=0;i<ranked.length;){
    let j=i+1;
    while(j<ranked.length && ranked[j].entry.constant===ranked[i].entry.constant && ranked[j].entry.priority===ranked[i].entry.priority)j++;
    const byBook=new Map<string,typeof ranked>();
    for(const candidate of ranked.slice(i,j)){
      const bucket=byBook.get(candidate.book.id)??[];
      bucket.push(candidate);byBook.set(candidate.book.id,bucket);
    }
    const buckets=[...byBook.values()];
    for(let index=0;index<Math.max(...buckets.map(b=>b.length));index++)
      for(const bucket of buckets)if(bucket[index])sorted.push(bucket[index]);
    i=j;
  }
  const selected:LoreEntry[]=[],diagnostics:LoreDiagnostic[]=[];
  const used=new Map<string,number>();let total=0,optionalTotal=0;
  for(const {entry,book} of sorted) {
    const result=assess(entry,book,history,random,regex[entry.id]);
    const d=result.diagnostic;diagnostics.push(d);
    if(!result.eligible) continue;
    // Keep chat responsive: never fail a request solely because optional lore
    // exceeds its configured budget. Preserve whole entries when possible.
    const available=Math.min(remainingBudget-total,entry.constant?remainingBudget-total:Math.min(loreLimits.promptChars-optionalTotal,book.charBudget-(used.get(book.id)||0)));
    // Float Android's prompt assembler activates worldbook entries first,
    // then places their content in the selected prompt slot. Keep passage
    // retrieval for oversized entries rather than silently disabling a
    // persistent rule solely because the entire entry cannot fit.
    // Persistent instructions are indivisible: extracting a keyword-matched
    // sentence can drop a nearby prohibition or exception and invert the rule.
    // Optional reference entries may still use passage retrieval.
    // Upstream inserts whole activated entries; never rewrite or excerpt their text.
    const effective={...entry,content:entry.content.length+2<=available?entry.content:""};
    const cost=effective.content.length+2,bookUsed=used.get(book.id)||0;
    if(!effective.content.trim()){d.reason="context-budget";continue;}
    if(entry.constant && total+cost>remainingBudget) {
      // A constant entry receives first claim on the shared context budget.
      // If no complete passage fits, keep the request responsive and record
      // the omission instead of silently pretending it was injected.
      d.reason="context-budget";
      continue;
    }
    if(!entry.constant && (total+cost>remainingBudget || optionalTotal+cost>loreLimits.promptChars)){d.reason="context-budget";continue;}
    if(!entry.constant && bookUsed+cost>book.charBudget){d.reason="book-budget";continue;}
    if(!entry.constant){used.set(book.id,bookUsed+cost);optionalTotal+=cost;}
    total+=cost;selected.push(effective);
    d.outcome="injected";d.completeness=effective.content===entry.content?"full":"partial";d.reason="injected";
  }
  return {entries:selected,activated:selected.map(e=>e.id),diagnostics,regexErrors:Object.fromEntries(Object.entries(regex).filter(([,r])=>r.error).map(([id,r])=>[id,r.error]))};
}
/**
 * Worldbook placement follows the upstream assembler's position classes:
 * before-character, after-character, and depth-relative history injection.
 * Legacy placement names are mapped at the boundary; stored records stay intact.
 * Source: vendor/float-android/llm-prompt-assembler.ts (AGPL-3.0).
 */
export interface LorePromptPreset {
  prompts: Array<{identifier:string;marker?:boolean;content?:string;enabled?:boolean;role?:"system"|"user"|"assistant"}>;
  prompt_order?: Array<{identifier:string;enabled?:boolean}>;
}
export function injectLore(
  system: string,
  history: ContextMessage[],
  entries: LoreEntry[],
  preset?: LorePromptPreset | null,
): ContextMessage[] {
  const active = entries.map(normalizeEntry).filter(e => e.content.trim());
  const ordered = (items: LoreEntry[]) => [...items].sort((a,b) =>
    (Number(a.rawMetadata?.insertion_order ?? a.priority ?? 50) -
     Number(b.rawMetadata?.insertion_order ?? b.priority ?? 50)));
  // Resolve context macros at assembly time rather than rewriting stored lore.
  const latest = (role: "user" | "assistant") =>
    [...history].reverse().find(m => m.role === role)?.content ?? "";
  const macroValues: Record<string,string> = {
    char: system.match(/角色：([^\n]+)/)?.[1] ?? "",
    user: "用户",
    lastUserMessage: latest("user"),
    lastCharMessage: latest("assistant"),
    lastMessage: history.at(-1)?.content ?? "",
  };
  const expand = (value:string) => value.replace(/\{\{(char|user|lastUserMessage|lastCharMessage|lastMessage)\}\}/gi,
    (original,name:string) => macroValues[Object.keys(macroValues).find(k => k.toLowerCase() === name.toLowerCase()) ?? ""] ?? original);
  const message = (e: LoreEntry): ContextMessage => ({
    role: e.role ?? "system",
    content: expand(e.content),
  });
  const before = ordered(active.filter(e => e.insertionPosition === "before-profile"));
  const after = ordered(active.filter(e => e.insertionPosition === "after-profile"));
  const beforeConversation = ordered(active.filter(e => e.insertionPosition === "before-conversation"));
  const afterConversation = ordered(active.filter(e => e.insertionPosition === "after-conversation"));
  const atDepth = ordered(active.filter(e => e.insertionPosition === "at-depth"));
  // Preset-driven marker placement: disabled markers stay disabled, and
  // the supplied prompt order determines where worldbook blocks appear.
  // The application relies on a stable first system message for Gemini,
  // time, memory and sticker instructions. A preset may reorder/disable
  // markers, but must never erase or demote the character's base system rules.
  const result: ContextMessage[] = [{role:"system",content:system}];
  if (preset) {
    const promptById = new Map(preset.prompts.map(p => [p.identifier,p]));
    const order = preset.prompt_order?.length
      ? preset.prompt_order : preset.prompts.map(p => ({identifier:p.identifier,enabled:true}));
    const seen = new Set<string>();
    for (const item of order) {
      if (seen.has(item.identifier)) continue;
      seen.add(item.identifier);
      const p = promptById.get(item.identifier);
      if (!p || item.enabled === false || p.enabled === false) continue;
      if (p.marker) {
        if (p.identifier === "worldInfoBefore") result.push(...before.map(message));
        else if (p.identifier === "worldInfoAfter") result.push(...after.map(message));
        // charDescription is already anchored as the first system message.
      } else if (p.content?.trim()) {
        result.push({role:p.role ?? "system",content:expand(p.content)});
      }
    }
  } else {
    result.push(...before.map(message),...after.map(message));
  }
  // Conversation-relative positions are distinct from the character-profile
  // marker slots; keep the stored history in its original order.
  result.push(...beforeConversation.map(message));
  const slots: ContextMessage[][] = Array.from({length:history.length+1},()=>[]);
  for(const e of atDepth){
    const depth = Math.max(0,Math.floor(e.insertionDepth ?? 4));
    const index = Math.max(0,history.length-depth);
    slots[index].push(message(e));
  }
  for(let i=0;i<history.length;i++){
    result.push(...slots[i],history[i]);
  }
  result.push(...slots[history.length]);
  result.push(...afterConversation.map(message));
  return result;
}
export async function loreForConversation(
  c: Conversation,
  history: Message[],
  remainingBudget = loreLimits.promptChars,
  random: () => number = Math.random,
) {
  const skippedBooks: {lorebookId:string;reason:"book-disabled"|"out-of-scope"}[] = [];
  const books = await db.lorebooks.filter(b => {
    const inScope = b.global || (c.mode === "world" && !!c.worldId && b.worldIds.includes(c.worldId));
    if(!inScope || !b.enabled) {skippedBooks.push({lorebookId:b.id,reason:!inScope?"out-of-scope":"book-disabled"});return false;}
    return true;
  }).toArray();
  // Load each mounted book concurrently. Serial IndexedDB reads made prompt
  // assembly latency grow with the number of enabled worldbooks.
  const bookEntries = await Promise.all(books.map(async book => ({
    book,
    entries: await db.loreEntries.where("lorebookId").equals(book.id).toArray(),
  })));
  const candidates: LoreCandidate[] = bookEntries.flatMap(({book,entries}) =>
    entries.map(raw => ({entry:normalizeEntry(raw),book})));
  return {...planLore(
    candidates,
    history,
    remainingBudget,
    random,
    {},
  ), skippedBooks, entryScopes:Object.fromEntries(candidates.map(({entry,book})=>[entry.id,book.global?'global' as const:'world' as const]))};
}
