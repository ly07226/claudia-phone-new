// Integrated from Float Android 363630d47198a193e1ed03a5a1af6dfdd58aa70e.
// Business inputs are Claudia's actual persisted records; output is native request messages.
import type {Character,World} from './store';
import type {Message as ChatMessage,ContextImage,ContextMessage,WorldCharacterProfile} from './chatTypes';
import type {UserIdentity} from './userIdentity';
import type {LoreEntry as WorldBookEntry,Lorebook} from './loreTypes';
import type {PresetConfig,Prompt,PromptOrderEntry,RegexConfig} from './promptTypes';
import {MacroEngine,postProcessTrim} from './promptMacros';
import {matchesActiveTags} from './promptTags';
import {formatPromptTimestamp,getPromptTimestampOptionsForTimeContext,resolvePromptTimeAware,type PromptTimestampOptions} from './promptTime';
import {buildCharacterTimeContext,type CharacterTimeContext} from './characterClock';
type StateValue={name:string;value:number};
type RecentBlock={tag:string;content:string};
/** Appended to the prompt when a conversation opts into “禁用动作描写”:
 *  the next reply must be dialogue only. It is a late instruction on
 *  purpose — the built-in guidance only permits action description
 *  (there is no single preset entry to remove), so this overrides it.
 *  Wording matters: an earlier version said “只输出角色说出口的台词”
 *  and the model read “台词” as quoted speech, wrapping every line in
 *  “”. So this says “直接输出角色说的话” and explicitly forbids
 *  wrapping dialogue in quotes. */
export const DISABLE_ACTION_DESCRIPTION_INSTRUCTION='【本会话已禁用动作描写】直接输出角色说的话，不要写动作、神态、肢体或场景描写；不要用括号、星号或叙述句描写角色在做什么、是什么表情、身处什么场景。直接写对话内容本身，不要给对话加引号：不要用“”或 "" 包裹对话，也不要在每句话前后加引号；只说对话内容，不要为对话配动作。';
export type LLMMessageRole = "system" | "user" | "assistant" | "tool";
export type LLMToolCallPayload = { id: string; name: string; args: Record<string, unknown>; thoughtSignature?: string };

export type LLMContentPart =
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export type LLMMessage = {
    role: LLMMessageRole;
    content: string;
    images?:ContextImage[];
    reasoning?: string;
    openRouterReasoningDetails?: unknown[];
    toolCalls?: LLMToolCallPayload[];
    toolCallId?: string;
    name?: string;
    /** 标记本条为"静态前缀"的末尾：Anthropic 会在此打 cache_control 断点 */
    cacheBreakpoint?: boolean;
    _debugMeta?: {
        marker?: string;
        depth?: number;
        order?: number;
        _fromHistory?: boolean;
    };
};

export interface PromptSourceBlock {text:string;role:ContextMessage['role'];marker?:string;depth:number}
export interface AssemblerInput {
    onLoreEntry?:(entry:WorldBookEntry,reason:NativeLoreReason)=>void;
    onSourceBlock?:(block:PromptSourceBlock)=>void;
    loadCharacters?: () => readonly { name: string }[];
    currentInput?:string;
    character: Character;
    history: ChatMessage[];
    preset: PresetConfig | null;
    worldBooks: Lorebook[];
    loreEntries:WorldBookEntry[];
    world?:World;
    worldProfile?:WorldCharacterProfile;
    imagesByMessage?:ReadonlyMap<string,ContextImage[]>;
    validQuotes?:ReadonlySet<string>;
    regexes: RegexConfig[];
    userIdentity?: UserIdentity | null;
    userName?: string;
    appId?: string;
    /** Multi-tag filtering: entry is included only when ALL its tags ⊆ appTags. Overrides appId for tag matching. */
    appTags?: string[];
    featureFilterEnabled?: boolean;
    nativeToolHistory?: boolean;
    initialStateValues?: StateValue[];
    followUpCount?: number;
    followUpDelay?: number;
    timedWakeElapsedMinutes?: number;
    timedWakeIntent?: string;
    periodCareContext?: string;
    scheduleSummary?: string;
    currentSchedule?: string;
    longTermMemories?: string;
    coreMemories?: string;
    worldBookActivationContext?: string;  // override history-based keyword activation context
    /** Explicit opt-in for the Claudia-only world-book fallback (preset
     *  `worldBookFallback`). Default false = Float behavior: when the preset
     *  omits/disables the worldInfo markers — or no preset is active at all —
     *  activated world-book entries are NOT injected past the preset switch.
     *  Only when true does the assembler inject them as a fallback. */
    enableWorldBookFallback?: boolean;
    /** Per-conversation opt-in ("禁用动作描写"): when true, the character's
     *  replies must not include action/scene description — dialogue only.
     *  Default false = current behaviour. */
    disableActionDescription?: boolean;
    //      // true = skip keyword matching, activate all non-disabled entries
    recentBlocks?: RecentBlock[];          // per-feature recent data blocks; last block wraps history
    // Native history uses the existing Message timeline; no parallel recent-item model.
    // // chronological short-term timeline mixing events and surviving history
    customStickerNames?: string;           // comma-separated custom sticker names for {{customStickers}} macro
    customStickerExample?: string;         // e.g. [表情包:小猫疑惑] for {{stickerExample}} macro
    musicLocal?: string;                   // local music titles for {{musicLocal}} macro
    musicCloud?: string;                   // netease playlist summary for {{musicCloud}} macro
    musicOnlineHint?: string;              // online search hint for {{musicOnlineHint}} macro
    timeContext?: CharacterTimeContext;     // precomputed system/character local time context
    promptTimestampOptions?: PromptTimestampOptions; // chat-history timestamp display options
    timeAware?: boolean;                   // when true, inject timestamps into chat history
    enableVision?: boolean;                // when true, image/sticker messages can send actual image data to LLM
    vnScenes?: string;                     // comma-separated VN scene names for {{vnScenes}} macro
    vnSprites?: string;                    // comma-separated VN sprite keys for {{vnSprites}} macro
    vnBeats?: string;                      // formatted beats outline for {{vnBeats}} macro
    vnCurrentBeat?: string;                // current beat title+description for {{vnCurrentBeat}} macro
    affinity?: string;                     // character's affinity toward user (0-100) for {{affinity}} macro
    tools?: string;                          // formatted tool definitions for {{tools}} macro
    cocreateWriteActions?: string;           // full co-create action set for {{cocreateWriteActions}} macro (write mode)
    cocreateReadActions?: string;            // read-only co-create action set for {{cocreateReadActions}} macro (discuss mode)
    groupTools?: string;                     // formatted tool definitions for {{groupTools}} macro (group chat)
    customAppRichMediaDirectives?: string;   // formatted custom app rich-media directives
    chatBilingualInstruction?: string;       // session-specific bilingual output rule for {{chatBilingualInstruction}}
    statusRegionSection?: string;            // {{statusRegionSection}} — 状态区章节（native 原文 / 空 / 自定义契约）
    statusRegionExampleLine?: string;        // {{statusRegionExampleLine}} — 主动消息输出示例中的状态区行
    statusRegionComposition?: string;        // {{statusRegionComposition}} — 文字聊天模式【输出构成】行
    statusRegionFullExample?: string;        // {{statusRegionFullExample}} — 完整示例中的状态值+内心行
    offlineBilingualInstruction?: string;    // offline-mode bilingual output rule for {{offlineBilingualInstruction}}
    offlineSummaryTag?: string;              // XML tag used for offline-mode summary output
    checkPhoneBilingualInstruction?: string; // checkphone bilingual output rule for {{checkPhoneBilingualInstruction}}
    xiaohongshuBilingualInstruction?: string; // independent Xiaohongshu bilingual output rule for {{xiaohongshuBilingualInstruction}}
    phoneAppId?: string;
    phoneAppLabel?: string;
    phoneSnapshotSummary?: string;
    phoneLastRefreshAt?: string;
    characterRelations?: string;          // formatted world-group relationship marker
    dwellingContext?: string;               // formatted dwelling layout snapshot for cross-app reference
    dwellingRoom?: string;
    dwellingFurniture?: string;
    dwellingItem?: string;
    dwellingItemPreview?: string;
    bookTitle?: string;
    chapterTitle?: string;
    chapterContent?: string;
    annotationHistory?: string;
    noteWallContext?: string;
    diaryEntryContext?: string;
    xiaohongshuFeedContext?: string;
    xiaohongshuUserPostContext?: string;
    xiaohongshuCommentContext?: string;
    xiaohongshuMentionContext?: string;
    interviewTheme?: string;
    interviewHostName?: string;
    interviewGuests?: string;
    interviewGuestCount?: string;
    interviewCurrentGuest?: string;
    interviewOtherGuests?: string;
    interviewQuestion?: string;
    interviewTranscript?: string;
    interviewPhase?: string;
    interviewRound?: string;
    interviewUserAnswer?: string;
    interviewCharacterAnswerHistory?: string;
    cocreateProjectContext?: string;
    cocreateCurrentMode?: string;
    cocreateCurrentChapter?: string;
    cocreateChapterIndex?: string;
    cocreateArchivedChapterContext?: string;
    cocreateWriterNotebook?: string;
}

type PromptBlock = {
    text: string;
    role: LLMMessageRole;
    depth: number;
    order: number;
    marker: string;
    fromHistory?: boolean;
    imageUrl?: string;
    images?:ContextImage[];      // vision: image URL/data URL attached to this prompt block
    reasoning?: string;
    openRouterReasoningDetails?: unknown[];
    toolCalls?: LLMToolCallPayload[];
    toolCallId?: string;
    toolName?: string;
    cacheBreakpoint?: boolean;  // 静态前缀区的最后一格（Anthropic cache_control 断点）
};


function resolveHistoryPromptRole(msg:ChatMessage): 'system'|'user'|'assistant' {
 return msg.role==='tool'?'user':msg.role;
}
function mergeMarkerText(base?: string, next?: string): string | undefined {
    const parts = [base, next]
        .flatMap(value => (value ? value.split(" + ") : []))
        .map(part => part.trim())
        .filter(Boolean);
    if (parts.length === 0) return undefined;
    return Array.from(new Set(parts)).join(" + ");
}

function resolveTimeAware(value?: boolean): boolean {
    return resolvePromptTimeAware(value);
}

function applyTimeContextToMacroEngine(engine: MacroEngine, timeContext: CharacterTimeContext): void {
    engine.timeContext = timeContext.timeContext;
    engine.systemTimeZone = timeContext.systemTimeZone;
    engine.characterTime = timeContext.characterTime;
    engine.characterTimeZone = timeContext.characterTimeZone;
    engine.characterWeekday = timeContext.characterWeekday;
}

// ── Helper: normalize role string → LLMMessageRole ──
function normalizeRole(role: string): LLMMessageRole {
    if (role === "user" || role === "assistant" || role === "system") return role;
    return "system";
}

// ── Helper: build user persona text ──
export function buildUserPersonaText(userIdentity: UserIdentity | null | undefined, resolvedUserName: string): string {
    const parts: string[] = [];
    if (userIdentity) {
        parts.push(`The user's name is ${userIdentity.name}.`);
        if (userIdentity.gender && userIdentity.gender !== "保密") parts.push(`Gender: ${userIdentity.gender}`);
        if (userIdentity.age) parts.push(`Age: ${userIdentity.age}`);
        if (userIdentity.occupation) parts.push(`Occupation: ${userIdentity.occupation}`);
        if (userIdentity.bio) parts.push(`Bio: ${userIdentity.bio}`);
        if (userIdentity.customSetting) parts.push(`${userIdentity.customSetting}`);
    } else {
        parts.push(`The user's name is ${resolvedUserName}.`);
    }
    return parts.join("\n");
}

// ── Helper: determine processing order from prompt_order ──
// 预设发布后新增的 markers：老预设副本里整条目缺失（prompt_order 和 prompts 都没有），
// 不合成的话新功能在老用户上静默失效。这里只列"预设时代不存在、用户不可能主动删过"
// 的标识符——缺席必然意味着"没见过"，可安全补到 divider 前。
const SYNTHESIZED_MARKERS = ["characterSkills"];

export function buildProcessingOrder(preset: PresetConfig): Prompt[] {
    if (!preset.prompt_order?.length) return preset.prompts;

    const map = new Map(preset.prompts.map(p => [p.identifier, p]));
    const ordered: Prompt[] = [];
    const seen = new Set<string>();

    for (const entry of preset.prompt_order) {
        if (seen.has(entry.identifier)) continue;
        seen.add(entry.identifier);
        const prompt = map.get(entry.identifier);
        if (prompt) {
            ordered.push(prompt);
        } else {
            // Marker entry not in prompts array — create synthetic marker
            ordered.push({
                identifier: entry.identifier,
                name: entry.identifier,
                role: "system",
                content: "",
                injection_depth: 0,
                enabled: true,
                marker: true,
            });
        }
    }

    for (const p of preset.prompts) {
        if (!seen.has(p.identifier)) {
            ordered.push(p);
            seen.add(p.identifier);
        }
    }

    // 补发新版 markers：插到 shortTermMemory divider 之前（与老预设的上下文区
    // 语义一致），没有 divider 则追加到末尾。群聊成员块循环在 divider 处 break，
    // 插到其前才能让成员各自渲染。
    for (const id of SYNTHESIZED_MARKERS) {
        if (seen.has(id)) continue;
        const marker: Prompt = {
            identifier: id,
            name: id,
            role: "system",
            content: "",
            injection_depth: 0,
            enabled: true,
            marker: true,
        };
        const dividerIdx = ordered.findIndex(p => p.marker && (p.identifier === "shortTermMemory" || p.identifier === "chatHistory"));
        if (dividerIdx >= 0) ordered.splice(dividerIdx, 0, marker);
        else ordered.push(marker);
    }

    return ordered;
}

// ── Helper: resolve effective tags for a prompt (new tags field > legacy featureTag + followUpOnly) ──
function getPromptTags(p: Prompt): string[] | null {
    if (p.tags && p.tags.length > 0) return p.tags;
    // Backward compat: convert legacy fields
    const legacy: string[] = [];
    if (p.featureTag) legacy.push(p.featureTag);
    if (p.followUpOnly) legacy.push("followup");
    return legacy.length > 0 ? legacy : null;
}

// ── Helper: check if prompt is enabled (prompt_order overrides prompt.enabled) ──
function isPromptEnabled(prompt: Prompt, promptOrder?: PromptOrderEntry[]): boolean {
    if (promptOrder) {
        const entry = promptOrder.find(e => e.identifier === prompt.identifier);
        if (entry) return entry.enabled;
    }
    return prompt.enabled;
}


// ── Helper: sanitize identifier into valid XML tag name ──
function toXmlTag(identifier: string): string {
    // Replace non-alphanumeric (except _ and -) with underscore, ensure starts with letter
    let tag = identifier.replace(/[^a-zA-Z0-9_\-]/g, "_");
    if (!/^[a-zA-Z]/.test(tag)) tag = "x_" + tag;
    return tag;
}

function wrapXml(tag: string, content: string): string {
    return `<${tag}>\n${content}\n</${tag}>`;
}

// ── Helper: get content for a marker entry ──
function applyWorldInfoRegex(text: string, regexGroups: RegexConfig[], ctx?: RegexContext): string {
    return applyRegex(text, regexGroups, 5, { isPrompt: true, ...ctx });
}

function getMarkerContent(
    identifier: string,
    character: Character,
    userPersonaText: string,
    wbBeforeEntries: WorldBookEntry[],
    wbAfterEntries: WorldBookEntry[],
    scheduleSummary?: string,
    coreMemories?: string,
    longTermMemories?: string,
    regexGroups?: RegexConfig[],
    regexCtx?: RegexContext,
    characterRelations?: string,
    dwellingContext?: string,
    skillActivationContext?: string,
    world?:World,
    profile?:WorldCharacterProfile,
): string | null {
    switch (identifier) {
        case "charDescription": {
            const base = `You are ${character.name}.\n${character.persona}`;
            // Read existing world data without rewriting the character card.
            const scoped=world?`\n世界：${world.name}\n简介：${world.description}\n规则：${world.rules||''}\n背景：${world.background||''}\n本世界角色设定：${profile?.setting||''}`:'';
            return scoped ? `${base}\n${scoped}` : base;
        }
        case "charPersonality":
            return character.speakingStyle?.trim() || null;
        case "personaDescription":
            return userPersonaText;
        case "worldInfoBefore": {
            if (wbBeforeEntries.length === 0) return null;
            const sorted = [...wbBeforeEntries].sort(compareWorldBookEntries);
            return sorted.map(e => regexGroups ? applyWorldInfoRegex(e.content, regexGroups, regexCtx) : e.content).join("\n\n");
        }
        case "worldInfoAfter": {
            if (wbAfterEntries.length === 0) return null;
            const sorted = [...wbAfterEntries].sort(compareWorldBookEntries);
            return sorted.map(e => regexGroups ? applyWorldInfoRegex(e.content, regexGroups, regexCtx) : e.content).join("\n\n");
        }
        case "calendarSchedule":
            return scheduleSummary?.trim() || null;
        case "memoryCore":
            return coreMemories?.trim() || null;
        case "memoryLongTerm":
            return longTermMemories?.trim() || null;
        case "characterRelations": {
            const relations = characterRelations?.trim();
            return relations || null;
        }
        case "dwellingContext": {
            if (dwellingContext?.trim()) return dwellingContext;
            // Auto-load from in-memory cache if not explicitly provided
            return null; // No dwelling store in Claudia.
        }
        // Claudia has no persisted Android skill/automation model.
        case "characterSkills": return null;
        case "chatHistory":     // backward compat
        case "shortTermMemory":
            return null; // handled separately — chat history injected via depth-based blocks
        default:
            return null;
    }
}

function resolveBeforeHistoryDepth(historyLength:number, chronologicalItemLength?:number){return Math.max(996,historyLength+2,(chronologicalItemLength??0)+2);}
function formatStateValuesForPrompt(values:StateValue[]|null|undefined){return values?.length?values.map(v=>`[${v.name}:${v.value}]`).join(''):'无（首次对话）';}
function formatChatTimestamp(at:number,options?:PromptTimestampOptions){return formatPromptTimestamp(at,options);}
function worldBookInsertionOrder(entry:WorldBookEntry):number {
    const value=entry.rawMetadata?.insertion_order;
    return typeof value==='number'&&Number.isFinite(value)?value:50;
}
/** 世界书同位置条目排序（Float 规则）：insertion_order 升序。
 *  没有 insertion_order 的条目（本机新建/旧数据）用 priority 降序兜底，
 *  再按创建时间、id，保证与旧行为一致且确定。 */
function compareWorldBookEntries(a:WorldBookEntry,b:WorldBookEntry):number{
    return worldBookInsertionOrder(a)-worldBookInsertionOrder(b)
        || b.priority-a.priority
        || a.createdAt-b.createdAt
        || String(a.id).localeCompare(String(b.id));
}
function isWBBeforePosition(entry:WorldBookEntry){return entry.insertionPosition==='before-profile';}
function isWBAtDepthPosition(entry:WorldBookEntry){return ['at-depth','before-conversation','after-conversation'].includes(entry.insertionPosition);}

/**
 * Core Engine: Assembles the final LLM payload array using Depth and Order injection rules.
 * 完全由预设驱动：宏展开、prompt_order（缺失时按 prompts 数组顺序）、
 * RELATIVE/ABSOLUTE injection_position 分类、标记条目定位。
 * 预设里没有的东西一律不注入——不存在人设/世界书/记忆的硬编码兜底。
 */
export function assemblePromptPayload(input: AssemblerInput): (ContextMessage & Pick<LLMMessage,'_debugMeta'|'cacheBreakpoint'>)[] {
    const { character, history, preset, worldBooks, regexes, userIdentity, userName = "User",
        longTermMemories, coreMemories, scheduleSummary } = input;
    const appId = input.appId ?? "chat";
    const filterEnabled = input.featureFilterEnabled !== false;
    const followUpCount = input.followUpCount ?? 0;
    // Compute active tags: appTags if provided, else derive from appId + followUpCount
    const activeTags: string[] = input.appTags
        ? [...input.appTags]
        : [appId, ...(followUpCount > 0 ? ["followup"] : [])];
    const followUpDelay = input.followUpDelay ?? 0;
    const timedWakeElapsedMinutes = input.timedWakeElapsedMinutes ?? 0;
    const timedWakeIntent = input.timedWakeIntent ?? "";
    const periodCareContext = input.periodCareContext ?? "";
    const resolvedUserName = userIdentity?.name || userName;
    const blocks: PromptBlock[] = [];
    const timeAware = resolveTimeAware(input.timeAware);
    const promptTimeContext = input.timeContext ?? buildCharacterTimeContext(undefined);
    const promptTimestampOptions = input.promptTimestampOptions
        ?? getPromptTimestampOptionsForTimeContext(promptTimeContext);

    // One native activation pass, inside the same assembly pipeline.
    const recentHistoryStr=input.worldBookActivationContext??history.slice(-10).map(m=>m.content).join('\n');
    const activatedWBEntries:WorldBookEntry[]=[];
    for(const book of worldBooks){
      for(const entry of input.loreEntries){
        if(entry.lorebookId!==book.id)continue;
        const reason=book.enabled?inspectWorldBookEntry(entry,recentHistoryStr):'book-disabled';
        input.onLoreEntry?.(entry,reason);
        if(reason==='injected')activatedWBEntries.push(entry);
      }
    }
    // 注入顺序统一按 insertion_order 升序（见 compareWorldBookEntries）：
    // marker/fallback 会再排一次，这里保证 at-depth 与无预设路径的并列顺序一致。
    activatedWBEntries.sort(compareWorldBookEntries);

    // {{state}} is the explicit state update input; keep it separate from chat history/short-term memory.
    const latestStateValues = input.initialStateValues;
    const stateStr = formatStateValuesForPrompt(latestStateValues);

    if (preset) {
        // ════════════════════════════════════════════════════════
        // PRESET DRIVEN PATH —— 所设即所得
        // 预设里有什么条目就注入什么，没有 prompt_order 时按 prompts
        // 数组顺序处理（与预设管理界面看到的顺序一致）。这里不做任何
        // 人设/世界书/记忆的硬编码兜底。
        // ════════════════════════════════════════════════════════

        const engine = new MacroEngine(character.name, resolvedUserName, input.loadCharacters ?? (() => [character]));
        applyTimeContextToMacroEngine(engine, promptTimeContext);
        engine.currentInput=input.currentInput??history.filter(m=>m.role==='user').at(-1)?.content??'';
        engine.lastUserMessage = history.filter(m => m.role === "user").pop()?.content ?? "";
        engine.lastCharMessage = history.filter(m => m.role === "assistant").pop()?.content ?? "";
        engine.lastMessage = history.length > 0 ? history[history.length - 1].content : "";
        engine.description = character.persona ?? "";
        engine.personality = character.speakingStyle ?? "";
        engine.persona = userIdentity?.bio ?? "";
        engine.stateStr = stateStr;
        engine.followUpCount = followUpCount;
        engine.followUpDelay = followUpDelay;
        engine.timedWakeElapsedMinutes = String(timedWakeElapsedMinutes);
        engine.timedWakeIntent = timedWakeIntent;
        engine.periodCareContext = periodCareContext;
        engine.customStickerNames = input.customStickerNames ?? "";
        engine.customStickerExample = input.customStickerExample ?? "";
        engine.musicLocal = input.musicLocal ?? "";
        engine.musicCloud = input.musicCloud ?? "";
        engine.musicOnlineHint = input.musicOnlineHint ?? "";
        engine.currentSchedule = input.currentSchedule ?? "";
        engine.vnScenes = input.vnScenes ?? "";
        engine.vnSprites = input.vnSprites ?? "";
        engine.vnBeats = input.vnBeats ?? "";
        engine.vnCurrentBeat = input.vnCurrentBeat ?? "";
        engine.affinity = input.affinity ?? "";
        engine.tools = input.tools ?? "";
        engine.cocreateWriteActions = input.cocreateWriteActions ?? "";
        engine.cocreateReadActions = input.cocreateReadActions ?? "";
        engine.groupTools = input.groupTools ?? "";
        engine.customAppRichMediaDirectives = input.customAppRichMediaDirectives ?? "";
        engine.chatBilingualInstruction = input.chatBilingualInstruction ?? "";
        engine.statusRegionSection = input.statusRegionSection ?? "";
        engine.statusRegionExampleLine = input.statusRegionExampleLine ?? "";
        engine.statusRegionComposition = input.statusRegionComposition ?? "";
        engine.statusRegionFullExample = input.statusRegionFullExample ?? "";
        engine.offlineBilingualInstruction = input.offlineBilingualInstruction ?? "";
        engine.offlineSummaryTag = input.offlineSummaryTag ?? "summary";
        engine.checkPhoneBilingualInstruction = input.checkPhoneBilingualInstruction ?? "";
        engine.xiaohongshuBilingualInstruction = input.xiaohongshuBilingualInstruction ?? "";
        engine.phoneAppId = input.phoneAppId ?? "";
        engine.phoneAppLabel = input.phoneAppLabel ?? "";
        engine.phoneSnapshotSummary = input.phoneSnapshotSummary ?? "";
        engine.phoneLastRefreshAt = input.phoneLastRefreshAt ?? "";
        engine.dwellingRoom = input.dwellingRoom ?? "";
        engine.dwellingFurniture = input.dwellingFurniture ?? "";
        engine.dwellingItem = input.dwellingItem ?? "";
        engine.dwellingItemPreview = input.dwellingItemPreview ?? "";
        engine.bookTitle = input.bookTitle ?? "";
        engine.chapterTitle = input.chapterTitle ?? "";
        engine.chapterContent = input.chapterContent ?? "";
        engine.annotationHistory = input.annotationHistory ?? "";
        engine.noteWallContext = input.noteWallContext ?? "";
        engine.diaryEntryContext = input.diaryEntryContext ?? "";
        engine.xiaohongshuFeedContext = input.xiaohongshuFeedContext ?? "";
        engine.xiaohongshuUserPostContext = input.xiaohongshuUserPostContext ?? "";
        engine.xiaohongshuCommentContext = input.xiaohongshuCommentContext ?? "";
        engine.xiaohongshuMentionContext = input.xiaohongshuMentionContext ?? "";
        engine.interviewTheme = input.interviewTheme ?? "";
        engine.interviewHostName = input.interviewHostName ?? "";
        engine.interviewGuests = input.interviewGuests ?? "";
        engine.interviewGuestCount = input.interviewGuestCount ?? "";
        engine.interviewCurrentGuest = input.interviewCurrentGuest ?? "";
        engine.interviewOtherGuests = input.interviewOtherGuests ?? "";
        engine.interviewQuestion = input.interviewQuestion ?? "";
        engine.interviewTranscript = input.interviewTranscript ?? "";
        engine.interviewPhase = input.interviewPhase ?? "";
        engine.interviewRound = input.interviewRound ?? "";
        engine.interviewUserAnswer = input.interviewUserAnswer ?? "";
        engine.interviewCharacterAnswerHistory = input.interviewCharacterAnswerHistory ?? "";
        engine.cocreateProjectContext = input.cocreateProjectContext ?? "";
        engine.cocreateCurrentMode = input.cocreateCurrentMode ?? "";
        engine.cocreateCurrentChapter = input.cocreateCurrentChapter ?? "";
        engine.cocreateChapterIndex = input.cocreateChapterIndex ?? "";
        engine.cocreateArchivedChapterContext = input.cocreateArchivedChapterContext ?? "";
        engine.cocreateWriterNotebook = input.cocreateWriterNotebook ?? "";

        const userPersonaText = buildUserPersonaText(userIdentity, resolvedUserName);
        const processingOrder = buildProcessingOrder(preset!);

        // Classify WB entries for marker placement
        const wbBeforeEntries = activatedWBEntries.filter(e => isWBBeforePosition(e));
        const wbAfterEntries = activatedWBEntries.filter(e => !isWBBeforePosition(e) && !isWBAtDepthPosition(e));
        const wbAtDepthEntries = activatedWBEntries.filter(e => isWBAtDepthPosition(e));

        const injectedWorldMarkers = new Set<string>();
        let orderIdx = 0;
        let afterChatHistory = false;
        let afterOrderIdx = 0;
        // 前缀缓存断点：静态区 = 开头一段连续的非 marker 预设条目；一旦出现
        // marker（人设/世界书/记忆——随会话状态变化的内容），静态区就结束。
        // 二级断点落在世界书 markers 之前的最后一个上下文 marker 上——人设/记忆
        // 半静态（按小时/天漂移），世界书激活逐轮变，分开缓存命中率最高。
        // Anthropic 会在标记块上打 cache_control（上限 4 个，用 2 个）。
        let staticZoneEnded = false;
        let lastStaticBlock: PromptBlock | null = null;
        let wbZoneSeen = false;
        let lastContextBlock: PromptBlock | null = null;
        const beforeHistoryDepth = resolveBeforeHistoryDepth(history.length, undefined);
        const absoluteEntries: { prompt: Prompt; content: string; promptIndex: number }[] = [];

        for (let promptIndex = 0; promptIndex < processingOrder.length; promptIndex += 1) {
            const p = processingOrder[promptIndex];

            // shortTermMemory (or legacy chatHistory) marker: entries after this go to depth 0.
            // 分界作用不受开关影响（关掉也不改变其余条目的排序）；开关只控制历史/短期记忆是否注入，见 CHAT HISTORY 段。
            if (p.marker && (p.identifier === "shortTermMemory" || p.identifier === "chatHistory")) {
                afterChatHistory = true;
                continue;
            }

            if (!isPromptEnabled(p, preset!.prompt_order)) continue;

            // Tag-based filtering: entry's tags must ALL be present in activeTags
            if (filterEnabled && !p.marker) {
                const entryTags = getPromptTags(p);
                if (entryTags && !entryTags.every(t => activeTags.includes(t))) continue;
            }

            if (p.marker) {
                // A preset can repeat a world-info marker; each activated entry must appear once.
                if ((p.identifier === 'worldInfoBefore' || p.identifier === 'worldInfoAfter')
                    && injectedWorldMarkers.has(p.identifier)) continue;

                let markerContent = getMarkerContent(
                    p.identifier, character, userPersonaText,
                    wbBeforeEntries, wbAfterEntries,
                    scheduleSummary,
                    coreMemories,
                    longTermMemories,
                    regexes, { macroEngine: engine, activeTags },
                    input.characterRelations,
                    input.dwellingContext,
                    recentHistoryStr,input.world,input.worldProfile,
                );
                if (markerContent) {
                    // Expand macros in marker content ({{char}}/{{user}} in char descriptions etc.)
                    markerContent = engine.expand(markerContent);
                    markerContent = postProcessTrim(markerContent).trim();
                    if (markerContent) {
                        if (p.identifier === 'worldInfoBefore' || p.identifier === 'worldInfoAfter') injectedWorldMarkers.add(p.identifier);
                        const xmlText = wrapXml(toXmlTag(p.identifier), markerContent);
                        if (afterChatHistory) {
                            blocks.push({
                                text: xmlText,
                                role: "system",
                                depth: 0,
                                order: 10 + afterOrderIdx++,
                                marker: p.identifier,
                            });
                        } else {
                            const block: PromptBlock = {
                                text: xmlText,
                                role: "system",
                                depth: beforeHistoryDepth,
                                order: orderIdx++,
                                marker: p.identifier,
                            };
                            blocks.push(block);
                            // marker 内容随会话状态变化——静态前缀区到此为止
                            staticZoneEnded = true;
                            // 世界书/技能模块逐轮激活，属于深易变区；其前的上下文
                            // markers（人设/记忆/日程）半静态，记为二级断点候选
                            if (/^(worldInfo|characterSkills)/i.test(p.identifier)) wbZoneSeen = true;
                            else if (!wbZoneSeen) lastContextBlock = block;
                        }
                    }
                }
                continue;
            }

            // Expand macros in prompt content
            let content = engine.expand(p.content);
            content = postProcessTrim(content).trim();
            if (!content) continue;

            const role = normalizeRole(p.role);

            if ((p.injection_position ?? 0) === 0) {
                // RELATIVE entry
                if (afterChatHistory) {
                    // After chatHistory marker → inject after chat history (depth 0)
                    blocks.push({
                        text: content,
                        role,
                        depth: 0,
                        order: 10 + afterOrderIdx++,
                        marker: p.name || p.identifier,
                    });
                } else {
                    // Before chatHistory marker -> system prompt area above the current history range.
                    const block: PromptBlock = {
                        text: content,
                        role,
                        depth: beforeHistoryDepth,
                        order: orderIdx++,
                        marker: p.name || p.identifier,
                    };
                    blocks.push(block);
                    // 还在开头连续静态区里 → 记为候选断点（每推一个就后移，最后的成为断点）
                    if (!staticZoneEnded) lastStaticBlock = block;
                }
            } else {
                // ABSOLUTE: will be injected at specific chat depth
                absoluteEntries.push({ prompt: p, content, promptIndex });
            }
        }

        // Sort and inject ABSOLUTE entries
        const rolePriority: Record<string, number> = { system: 0, user: 1, assistant: 2 };
        absoluteEntries.sort((a, b) => {
            const da = a.prompt.injection_depth ?? 0;
            const db = b.prompt.injection_depth ?? 0;
            if (da !== db) return da - db;
            if (a.promptIndex !== b.promptIndex) return a.promptIndex - b.promptIndex;
            return (rolePriority[normalizeRole(a.prompt.role)] ?? 9) - (rolePriority[normalizeRole(b.prompt.role)] ?? 9);
        });

        let prevAbsDepth = -1;
        let absDepthOrder = 0;
        absoluteEntries.forEach(entry => {
            const d = entry.prompt.injection_depth ?? 0;
            if (d !== prevAbsDepth) { absDepthOrder = 0; prevAbsDepth = d; }
            blocks.push({
                text: entry.content,
                role: normalizeRole(entry.prompt.role),
                depth: d,
                order: absDepthOrder++, // lower than history's 999 → appears before history at same depth
                marker: entry.prompt.name || entry.prompt.identifier,
            });
        });

        // 缓存断点：静态区末尾 + 世界书之前的上下文区末尾各一个
        if (lastStaticBlock) lastStaticBlock.cacheBreakpoint = true;
        if (lastContextBlock) lastContextBlock.cacheBreakpoint = true;

        // WB fallback is an explicit opt-in (preset `worldBookFallback`, default
        // off = Float behavior): only when the preset author turns it on do
        // activated lore entries get injected despite a disabled/omitted
        // world-info marker. Otherwise the preset switch is final — a marker
        // the preset omits or disables means its entries stay out.
        // Preserve marker placement when available; only provide the missing category as a fallback.
        if (input.enableWorldBookFallback === true) for (const [identifier, entries] of [
            ['worldInfoBefore', wbBeforeEntries],
            ['worldInfoAfter', wbAfterEntries],
        ] as const) {
            if (!entries.length) continue;
            if (injectedWorldMarkers.has(identifier)) continue;
            const content = [...entries].sort(compareWorldBookEntries)
                .map(entry => postProcessTrim(engine.expand(applyWorldInfoRegex(entry.content, regexes, {macroEngine:engine,activeTags}))).trim())
                .filter(Boolean).join('\n\n');
            if (content) {
                // Place fallback on the correct side of the actual character description,
                // rather than appending both world-info categories at the end of the prefix.
                const charBlock = blocks.find(block => block.marker === 'charDescription');
                const charDepth = charBlock?.depth ?? beforeHistoryDepth;
                const charOrder = charBlock?.order ?? orderIdx++;
                const before = identifier === 'worldInfoBefore';
                blocks.push({text:content,role:'system',depth:charDepth,
                    order:charOrder + (before ? -0.5 : 0.5),marker:`WB fallback: ${identifier}`});
            }
        }

        // World book at-depth entries (position=4) — injected at specific chat depth
        wbAtDepthEntries.forEach(entry => {
            let content = engine.expand(entry.content);
            content = postProcessTrim(content).trim();
            if (!content) return;
            content = applyWorldInfoRegex(content, regexes, { macroEngine: engine, activeTags });
            blocks.push({
                text: content,
                role: entry.role??"system",
                depth: entry.insertionPosition==='before-conversation'?history.length:entry.insertionPosition==='after-conversation'?0:(entry.insertionDepth??4),
                order: worldBookInsertionOrder(entry),
                marker: `WB: ${entry.primaryKeys.join(",")}`,
            });
        });

    }

    // Without a preset, activated lore entries are NOT injected by default:
    // preset === null only happens when the user explicitly turned presets off
    // ("关闭预设（仅聊天历史）"), so the preset switch is final here too.
    // Only the explicit world-book fallback opt-in keeps the old behaviour.
    if (!preset && input.enableWorldBookFallback === true && activatedWBEntries.length) {
        const engine = new MacroEngine(character.name, resolvedUserName, input.loadCharacters ?? (() => [character]));
        applyTimeContextToMacroEngine(engine, promptTimeContext);
        for (const entry of activatedWBEntries) {
            const content = postProcessTrim(engine.expand(applyWorldInfoRegex(entry.content, regexes, {macroEngine:engine,activeTags}))).trim();
            if (!content) continue;
            const atDepth = isWBAtDepthPosition(entry);
            blocks.push({
                text:content,
                role:atDepth ? (entry.role??'system') : 'system',
                depth:entry.insertionPosition==='after-conversation'?0
                    :entry.insertionPosition==='before-conversation'?history.length
                    :atDepth?(entry.insertionDepth??4):resolveBeforeHistoryDepth(history.length),
                order:atDepth?worldBookInsertionOrder(entry)
                    :entry.insertionPosition==='before-profile' ? worldBookInsertionOrder(entry)-100000
                    :worldBookInsertionOrder(entry),
                marker:`WB: ${entry.primaryKeys.join(',')}`,
            });
        }
    }

    // Per-conversation “禁用动作描写”: when on, the next reply must be
    // dialogue only — no action, expression, body-language or scene
    // description. There is no single preset entry that produces action
    // description (the built-in guidance only permits it, and the
    // character card may carry its own style), so this late system
    // instruction overrides the permissive guidance instead of removing
    // a prompt that does not exist. It only affects newly generated
    // replies: history, user messages, memory and world books are untouched.
    // Placed after every preset block at the same depth, so it lands last
    // in the merged system prompt, right before chat history.
    if (input.disableActionDescription === true) {
        blocks.push({
            text: DISABLE_ACTION_DESCRIPTION_INSTRUCTION,
            role: 'system',
            depth: resolveBeforeHistoryDepth(history.length),
            order: 1e9,
            marker: 'disableActionDescription',
        });
    }

    // --- CHAT HISTORY / SHORT-TERM MEMORY ---
    // shortTermMemory/chatHistory 标记条目被关闭时，跳过聊天历史与短期记忆注入
    // （标记的分界作用不受开关影响，见 prompt_order 循环）
    const historyMarkerPrompt = preset
        ? preset.prompts.find(p => p.marker && (p.identifier === "shortTermMemory" || p.identifier === "chatHistory"))
        : undefined;
    // 条目存在且开启才注入；条目被关闭或预设中没有该条目都不注入（没有就没有）。
    // 仅在完全未选择预设时保持注入兜底。
    const historyInjectionEnabled = !preset
        || (historyMarkerPrompt ? isPromptEnabled(historyMarkerPrompt, preset.prompt_order) : false);
    const useChronologicalShortTerm = false;

    if (!historyInjectionEnabled) {
        // 历史注入被关闭：不输出 <shortTermMemory>、近期动态与聊天记录
    } else if (preset) {
        // Wrap chat history section in XML tags with per-feature recent blocks
        const rb = input.recentBlocks ?? [];
        const lastBlock = rb.length > 0 ? rb[rb.length - 1] : null;
        // The last block wraps history (if it has empty content); others are complete blocks
        const historyWrapperTag = lastBlock && !lastBlock.content ? lastBlock.tag : null;

        blocks.push({
            text: "<shortTermMemory>",
            role: "system",
            depth: history.length + 1,
            order: 999,
            marker: "shortTermMemory-open",
        });

        // Emit non-current-feature blocks as complete XML blocks (above history)
        let blockOrder = 1001;
        for (const b of rb) {
            if (b === lastBlock && historyWrapperTag) continue; // skip — will wrap history
            if (!b.content) continue;
            blocks.push({
                text: `<${b.tag}>\n${b.content}\n</${b.tag}>`,
                role: "system",
                depth: history.length + 1,
                order: blockOrder++,
                marker: b.tag,
            });
        }

        // Current feature wraps history OR is emitted as a complete block
        if (historyWrapperTag && history.length > 0) {
            blocks.push({
                text: `<${historyWrapperTag}>`,
                role: "system",
                depth: history.length + 1,
                order: blockOrder++,
                marker: `${historyWrapperTag}-open`,
            });
            blocks.push({
                text: `</${historyWrapperTag}>`,
                role: "system",
                depth: 1,
                order: 1000,
                marker: `${historyWrapperTag}-close`,
            });
        }

        blocks.push({
            text: "</shortTermMemory>",
            role: "system",
            depth: 1,
            order: Number.MAX_SAFE_INTEGER,
            marker: "shortTermMemory-close",
        });
    }

    // --- History Messages ---
    if(historyInjectionEnabled){
      let prevTs='',prevRole='';
      history.forEach((msg,idx)=>{
        const role=resolveHistoryPromptRole(msg),depth=history.length-idx;
        const ts=timeAware&&msg.createdAt?formatChatTimestamp(msg.createdAt,promptTimestampOptions):'';
        const show=ts&&!(ts===prevTs&&role===prevRole);prevTs=ts;prevRole=role;
        let body=msg.content;
        if(msg.replyTo){
          const q=msg.replyTo,available=input.validQuotes?.has(msg.id);
          const preview=available?(q.part.kind==='text'?q.part.text:'图片'):'引用不可用：原消息已删除、版本变化或不在当前分支';
          body=`[回复 ${q.role==='user'?resolvedUserName:character.name}：「${preview}」]\n${body}`;
        }
        const images=input.imagesByMessage?.get(msg.id);
        if(!body.trim()&&!images?.length)return;
        blocks.push({text:show?`${ts}\n${body}`:body,role,depth,order:999,marker:`History [${depth}]`,fromHistory:true,images});
      });
    }

    // --- Sort: depth descending, then order ascending ---
    blocks.sort((a, b) => {
        if (b.depth !== a.depth) return b.depth - a.depth;
        return a.order - b.order;
    });

    if(input.onSourceBlock)for(const block of blocks){if(block.role!=='tool')input.onSourceBlock({text:block.text,role:block.role,marker:block.marker,depth:block.depth});}

    // --- Aggregate into final LLM messages ---
    // 走预设时只合并相邻的历史消息：预设条目本来就靠 role 交替表达结构，不能合。
    const finalPayload: LLMMessage[] = [];
    blocks.forEach(b => {
        const inputCtx: RegexContext = b.fromHistory
            ? { depth: b.depth, activeTags, history: true }
            : { activeTags };
        const processedText = b.role === "tool" ? b.text : applyInputRegex(b.text, regexes, inputCtx);
        const carriesNativeToolData = b.role === "tool" || Boolean(b.toolCalls?.length);

        const canMerge = preset
            ? (b.fromHistory && finalPayload.length > 0 &&
               finalPayload[finalPayload.length - 1].role === b.role &&
               finalPayload[finalPayload.length - 1]._debugMeta?._fromHistory === true &&
               !carriesNativeToolData &&
               !finalPayload[finalPayload.length - 1].toolCalls?.length &&
               finalPayload[finalPayload.length - 1].role !== "tool")
            : (finalPayload.length > 0 &&
               finalPayload[finalPayload.length - 1].role === b.role &&
               !carriesNativeToolData &&
               !finalPayload[finalPayload.length - 1].toolCalls?.length &&
               finalPayload[finalPayload.length - 1].role !== "tool");

        if (b.images?.length) {
            finalPayload.push({role:b.role,content:processedText,images:b.images,_debugMeta:{marker:b.marker,depth:b.depth,order:b.order,_fromHistory:b.fromHistory}});
        } else if (canMerge && typeof finalPayload[finalPayload.length - 1].content === "string") {
            (finalPayload[finalPayload.length - 1].content as string) += "\n\n" + processedText;
            finalPayload[finalPayload.length - 1]._debugMeta = {
                ...finalPayload[finalPayload.length - 1]._debugMeta,
                marker: mergeMarkerText(finalPayload[finalPayload.length - 1]._debugMeta?.marker, b.marker),
            };
        } else {
            finalPayload.push({
                role: b.role,
                content: processedText,
                reasoning: b.reasoning,
                openRouterReasoningDetails: b.openRouterReasoningDetails,
                toolCalls: b.toolCalls,
                toolCallId: b.toolCallId,
                name: b.toolName,
                cacheBreakpoint: b.cacheBreakpoint,
                _debugMeta: { marker: b.marker, depth: b.depth, order: b.order, _fromHistory: b.fromHistory },
            });
        }
    });

    // --- Post-process: merge any remaining consecutive same-role messages ---
    // This catches cases where preset entries (non-history) end up adjacent to
    // history messages with the same role, which can cause API errors.
    for (let i = finalPayload.length - 1; i > 0; i--) {
        const cur = finalPayload[i];
        const prev = finalPayload[i - 1];
        const canMerge = cur.role === prev.role
            && cur.role !== "tool"
            && !cur.toolCalls?.length
            && !prev.toolCalls?.length
            && typeof cur.content === "string"
            && typeof prev.content === "string"
            && !cur.images?.length && !prev.images?.length
            // 缓存断点边界不合并：跨过断点合并会让易变内容混进可缓存前缀
            && !cur.cacheBreakpoint
            && !prev.cacheBreakpoint;
        if (canMerge) {
            prev.content = prev.content + "\n\n" + cur.content;
            prev._debugMeta = {
                ...prev._debugMeta,
                marker: mergeMarkerText(prev._debugMeta?.marker, cur._debugMeta?.marker),
            };
            finalPayload.splice(i, 1);
        }
    }

    // 滚动断点：最后一条历史消息再打一次 cache_control——下一轮请求里
    // 它的字节不变（历史不可变），于是整段前缀（静态区+上下文+全部历史）
    // 命中 Anthropic 缓存；其后的尾部提醒/新消息走原价，不影响前缀匹配。
    for (let i = finalPayload.length - 1; i >= 0; i -= 1) {
        const m = finalPayload[i];
        if (m._debugMeta?._fromHistory === true && (m.role === "user" || m.role === "assistant")) {
            m.cacheBreakpoint = true;
            break;
        }
    }

    for(const m of finalPayload)if(m.role==='tool')throw Error('聊天协议不支持工具消息。');
    return finalPayload as (ContextMessage & Pick<LLMMessage,'_debugMeta'|'cacheBreakpoint'>)[];
}


export type NativeLoreReason='injected'|'entry-disabled'|'book-disabled'|'primary-miss'|'regex-error'|'probability';
/** One matching implementation, also used by existing preview/non-chat APIs. */
export function inspectWorldBookEntry(entry:WorldBookEntry,contextText:string,random:()=>number=Math.random):NativeLoreReason {
 if(!entry.enabled)return 'entry-disabled';
 if(entry.constant)return 'injected';
 const keys=entry.primaryKeys.map(k=>k.trim()).filter(Boolean);
 if(!keys.length)return 'primary-miss';
 let invalid=false;
 const matched=entry.regex?keys.some(k=>{
   // Native/imported slash-delimited keys use the same original cached parser.
   const regex=k.startsWith('/')?regexFromString(k):cachedRegExp(k,'i');
   if(!regex){invalid=true;return false;}return regex.test(contextText);
 }):keys.some(k=>contextText.toLowerCase().includes(k.toLowerCase()));
 if(!matched)return invalid?'regex-error':'primary-miss';
 if(entry.useProbability&&typeof entry.probability==='number'&&entry.probability<100){
  if(entry.probability<=0||random()*100>=entry.probability)return 'probability';
 }
 return 'injected';
}
export function isWorldBookEntryActivated(entry:WorldBookEntry,contextText:string,random:()=>number=Math.random):boolean{return inspectWorldBookEntry(entry,contextText,random)==='injected';}

// ── Regex Processing ─────────────────

/** Context passed to the regex engine to control which rules fire. */
export type RegexContext = {
    isMarkdown?: boolean;    // true when rendering for display
    isPrompt?: boolean;      // true when assembling prompt
    isEdit?: boolean;        // true when user is editing a message
    depth?: number;          // message depth (0 = latest)
    activeTags?: string[];   // current app tags used for tag-scoped rule filtering
    history?: boolean;       // true when the block is a chat history message (historyOnly rules only fire here)
    macroEngine?: MacroEngine;  // for {{char}} etc. in findRegex & replaceString
};

/**
 * Parse a regex string like `/pattern/flags` into a RegExp.
 * Returns null if invalid. Does NOT force any flags — uses exactly what the user wrote.
 *
 * Compiled regexes are cached: the same findRegex string is applied to every chat
 * message on every render, and recompiling per call is one of the hottest costs
 * in the app. lastIndex is reset on every cache hit so g/y regexes stay stateless.
 */
const COMPILED_REGEX_CACHE_LIMIT = 512;
const compiledRegexCache = new Map<string, RegExp | null>();

export function regexFromString(input: string): RegExp | null {
    const cached = compiledRegexCache.get(input);
    if (cached !== undefined) {
        if (cached) cached.lastIndex = 0;
        return cached;
    }
    let compiled: RegExp | null = null;
    try {
        const m = input.match(/(\/?)(.+)\1([a-z]*)/i);
        if (m) {
            if (m[3] && !/^(?!.*?(.).*?\1)[dgimsuyv]+$/.test(m[3])) {
                compiled = new RegExp(input);
            } else {
                compiled = new RegExp(m[2], m[3]);
            }
        }
    } catch {
        compiled = null;
    }
    if (compiledRegexCache.size >= COMPILED_REGEX_CACHE_LIMIT) compiledRegexCache.clear();
    compiledRegexCache.set(input, compiled);
    return compiled;
}

/** Shared cache for ad-hoc `new RegExp(source, flags)` calls (e.g. world-book keys). */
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

/** Escape special regex chars in a macro value so it can be embedded in a findRegex pattern. */
function sanitizeRegexMacro(x: string): string {
    if (!x || typeof x !== "string") return x;
    return x.replace(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/g, (s) => {
        switch (s) {
            case "\n": return "\\n";
            case "\r": return "\\r";
            case "\t": return "\\t";
            case "\v": return "\\v";
            case "\f": return "\\f";
            case "\0": return "\\0";
            default:   return "\\" + s;
        }
    });
}

/**
 * Remove trimStrings from a string (applied to each capture-group match).
 * macroEngine is used to expand macros inside each trimString before removal.
 */
function filterString(raw: string, trimStrings: string[] | undefined, macroEngine?: MacroEngine): string {
    if (!trimStrings || trimStrings.length === 0) return raw;
    let result = raw;
    for (const ts of trimStrings) {
        const expanded = macroEngine ? macroEngine.expand(ts) : ts;
        result = result.replaceAll(expanded, "");
    }
    return result;
}

/**
 * Run a single regex rule against a string.
 * Supports: {{match}}, $0-$N, $<name>, trimStrings, macro expansion in result.
 */
function runRegexRule(rule: import("./promptTypes").RegexRule, text: string, macroEngine?: MacroEngine): string {
    if (!rule.findRegex || !text) return text;

    // --- optionally substitute macros inside the findRegex pattern ---
    let regexString = rule.findRegex;
    if (rule.substituteRegex && macroEngine) {
        if (rule.substituteRegex === 2) {
            // ESCAPED: expand each macro individually, then escape regex-special chars in the resolved value
            regexString = rule.findRegex.replace(/\{\{([^{}]*?)\}\}/gs, (_m, body: string) => {
                const wrapped = `{{${body}}}`;
                const resolved = macroEngine.expand(wrapped);
                if (resolved === wrapped) return resolved; // unresolved macro, leave as-is
                return sanitizeRegexMacro(resolved);
            });
        } else {
            // RAW: just expand macros directly
            regexString = macroEngine.expand(regexString);
        }
    }

    const findRegex = regexFromString(regexString);
    if (!findRegex) return text;

    // Reset lastIndex for global/sticky regexes
    if (findRegex.global || findRegex.sticky) {
        findRegex.lastIndex = 0;
    }

    const newString = text.replace(findRegex, function (...args: unknown[]) {
        // Bridge {{match}} → $0
        const replaceStr = (rule.replaceString || "").replace(/\{\{match\}\}/gi, "$0");

        // Custom group replacement: handle $0, $1...$N, $<name> with trimStrings
        const replaced = replaceStr.replace(
            /\$(\d+)|\$<([^>]+)>/g,
            (_: string, num?: string, groupName?: string) => {
                let match: string | undefined;
                if (num !== undefined) {
                    match = args[Number(num)] as string | undefined;
                } else if (groupName) {
                    // Named group: last argument is the groups object
                    const groups = args[args.length - 1] as Record<string, string> | undefined;
                    match = groups && typeof groups === "object" ? groups[groupName] : undefined;
                }
                if (!match) return "";
                return filterString(match, rule.trimStrings, macroEngine);
            },
        );

        // Final macro substitution on the whole replacement result
        return macroEngine ? macroEngine.expand(replaced) : replaced;
    });

    return newString;
}

/**
 * Determine whether a rule should fire given the current context.
 * Applies rule filtering for display, prompt, edit, depth, and tag contexts.
 */
function shouldRunRule(
    rule: import("./promptTypes").RegexRule,
    placement: number,
    ctx: RegexContext,
): boolean {
    if (rule.disabled) return false;
    if (!rule.placement?.includes(placement)) return false;
    if (!matchesActiveTags(rule.tags, ctx.activeTags ?? [])) return false;
    // historyOnly gate: only fire on chat history message blocks
    if (rule.historyOnly === true && ctx.history !== true) return false;

    // markdownOnly / promptOnly / default filtering
    const { isMarkdown = false, isPrompt = false, isEdit = false, depth } = ctx;
    const md = rule.markdownOnly === true;
    const po = rule.promptOnly === true;
    const fires =
        (md && isMarkdown) ||
        (po && isPrompt) ||
        (!md && !po && !isMarkdown && !isPrompt);
    if (!fires) return false;

    // runOnEdit gate
    if (isEdit && !rule.runOnEdit) return false;

    // depth filtering
    if (typeof depth === "number") {
        if (rule.minDepth != null && rule.minDepth >= -1 && depth < rule.minDepth) return false;
        if (rule.maxDepth != null && rule.maxDepth >= 0 && depth > rule.maxDepth) return false;
    }

    return true;
}

/** Apply regex rules that match a given placement + context. */
function applyRegex(text: string, regexGroups: RegexConfig[], placement: number, ctx: RegexContext = {}): string {
    let result = text;
    for (const group of regexGroups) {
        for (const rule of group.rules) {
            if (!shouldRunRule(rule, placement, ctx)) continue;
            try {
                result = runRegexRule(rule, result, ctx.macroEngine);
            } catch {
                // Ignore bad regex rules safely
            }
        }
    }
    return result;
}

function applyInputRegex(text: string, regexGroups: RegexConfig[], ctx?: RegexContext): string {
    return applyRegex(text, regexGroups, 1, { isPrompt: true, ...ctx });
}

/**
 * Test a single regex rule against input text (for the UI test panel).
 * Uses the same production engine so behaviour matches exactly.
 * Creates a dummy MacroEngine with placeholder names to test macro expansion.
 */
export function testRegexRule(
    rule: import("./promptTypes").RegexRule,
    input: string,
): { output: string; matchCount: number; error?: string } {
    if (!rule.findRegex?.trim() || !input) return { output: input, matchCount: 0 };
    try {
        // Create a test MacroEngine so substituteRegex and macro replacement work in preview
        const testMacro = new MacroEngine("角色名", "用户名", () => []);

        // Resolve findRegex with macro substitution if enabled
        let resolvedFindRegex = rule.findRegex;
        if (rule.substituteRegex && rule.substituteRegex > 0) {
            if (rule.substituteRegex === 2) {
                resolvedFindRegex = rule.findRegex.replace(/\{\{([^{}]*?)\}\}/gs, (_m, body: string) => {
                    const wrapped = `{{${body}}}`;
                    const resolved = testMacro.expand(wrapped);
                    if (resolved === wrapped) return resolved;
                    return sanitizeRegexMacro(resolved);
                });
            } else {
                resolvedFindRegex = testMacro.expand(rule.findRegex);
            }
        }

        const findRegex = regexFromString(resolvedFindRegex);
        if (!findRegex) {
            return { output: input, matchCount: 0, error: "无法解析正则表达式" };
        }
        // Count matches first (need a global copy for matchAll)
        const globalCopy = new RegExp(findRegex.source, findRegex.flags.includes("g") ? findRegex.flags : findRegex.flags + "g");
        const matchCount = [...input.matchAll(globalCopy)].length;
        // Run the actual replacement through the production engine with macro support
        const output = runRegexRule(rule, input, testMacro);
        return { output, matchCount };
    } catch (e) {
        return { output: input, matchCount: 0, error: `正则语法错误：${(e as Error).message}` };
    }
}

// ── Group Chat Prompt Assembly ──────────────────────────────

