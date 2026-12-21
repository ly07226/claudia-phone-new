import {measureChatPhase} from './chatReadPerformance';
import {useChatDraft,ChatDraftInput,ChatDraftSend} from './ChatDraft';
import {useChatHistoryWindow} from './useChatHistoryWindow';
import {dataEqual} from './dataEqual';
import {chatDataRevision} from './chatDataRevision';
import {cloudConfigured,cloudFunctionRequest,hasCloudIdentity} from './cloudIdentity';
import type {CSSProperties} from 'react';
import {ChatHub} from './ChatHub';
import {takeChatOpen,openChatEvent,markVisibleChat} from './chatNotificationNavigation';
import {interruptionLabel,validInterruption} from './chatCompletion';
import {ReplyPending,ReplyFailureNotice} from './ReplyStatus';
import {prepareQuote,quoteSummary,quotedMessage} from './messageReferences';
import {partKey,type BubblePart} from './messageBubbles';
import type {MessageSelection} from './MessagePopover';
import {useGenerationTask, useGenerationFailures, getGenerationTask, retainGenerationFailure, startGenerationTask, stopGenerationTask, runningTask} from "./generationTasks";
import { AttachmentMenu, ChatExpandedPanel, StoredImage, useImageDraft, type ChatBottomPanel } from "./ImageAttachments";
import {listQqCloudBindings,newestQqBinding} from "./qqQrLogin";
import {syncQqDailyConversation} from "./qqDailySync";
import { FriendRequests } from "./FriendRequests";
import { isDailyFriend, checkDailyFriendApplications, clearChatHistory, deleteDailyFriend } from "./chatRelationships";
import { orderChatCharacters, saveChatSettings, searchableMessages } from "./chatPreferences";
import { identityFor } from "./userIdentity";
import { createEnterSendGuard } from "./enterSend";
import "./chatReplyButton.css";
import "./composerDouble.css";
import "./chatTime.css";
import "./chatHistoryCapsule.css";
import { chatTimeLabels } from "./chatTime";
import { Search, X } from "lucide-react";
import { liveQuery } from "dexie";
import { chatListPreviews, chatPreviewTime, type ChatPreview } from "./chatListPreview";
import { ChevronLeft, MoreHorizontal, Send, Square } from "lucide-react";
import { ChatManagement } from "./ChatManagement";
import { chatDisplayName } from "./chatPresentation";
import { useChatViewport } from "./useChatViewport";
import { useKeyboardAutoReply } from "./useKeyboardAutoReply";
import { observeComposerDebug } from "./composerDebug";
import { KeyboardDebugPanel } from "./KeyboardDebugPanel";
import { ConversationLayoutDebug } from "./ConversationLayoutDebug";
import { keyboardDebugEnabled, recordKeyboardDebug } from "./keyboardDebug";
import { activeMessages } from "./messagePath";
import { readTimelineDisplayPage } from "./timelines";
import { cachedTimelinePrefix } from "./timelineReadCache";
import { beginChatOpen } from "./chatOpenGate";
import { warmTimelineProjections } from "./timelinePrewarm";
import {
  cancelGeneration,
  invalidateGeneration,
  selectVariant,
} from "./messageOperations";
import { MessageAvatar, ChatMessage, MessageTools, SnapshotTools } from "./MessageUI";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { db, usePhone } from "./store";
import type { Conversation, ConversationPathNode, Message, MessageVariant, MessageQuote } from "./chatTypes";
import type { ApiConfig } from "./api";
import {
  getConversation,
  queueUserMessage,
  deleteConversation,
  resolveApi,
} from "./chatService";
const noVariants:MessageVariant[]=[];
/** Let the browser paint the chat view before IndexedDB work starts. Without a
 * paint yield, iOS Safari batches the view and the history read into one
 * frozen frame and the tap looks dead for seconds. The timeout is only a
 * fallback for environments where rAF never fires. */
function nextPaint():Promise<void>{
 return new Promise(resolve=>{
  let done=false;
  const finish=()=>{if(!done){done=true;resolve();}};
  const timer=window.setTimeout(finish,100);
  requestAnimationFrame(()=>requestAnimationFrame(()=>{window.clearTimeout(timer);finish();}));
 });
}
export function Chat({ worldId }: { worldId?: string }) {
  const s = usePhone();
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [openingChat,setOpeningChat]=useState(false);
  // Mirrors openingChat for async guards: state alone is stale inside the
  // liveQuery subscription and in-flight open() continuations.
  const openingChatRef=useRef(false);
  // Only an already opted-in cloud device reports foreground chat presence.
  // No login prompt, no automatic anonymous signup for ordinary local chats.
  useEffect(()=>{
    const id=conversation?.id;
    if(!id||id.startsWith("pending:")||!cloudConfigured()||!hasCloudIdentity())return;
    let alive=true;
    const report=(visible:boolean)=>{
      if(!alive||!navigator.onLine)return;
      void cloudFunctionRequest('claudia-chat-presence','POST',{conversationId:id,visible}).catch(()=>{});
    };
    const sync=()=>report(document.visibilityState==='visible'&&document.hasFocus());
    sync();
    const timer=window.setInterval(sync,15000);
    const hide=()=>report(false);
    document.addEventListener('visibilitychange',sync);
    window.addEventListener('focus',sync);
    window.addEventListener('blur',hide);
    window.addEventListener('pagehide',hide);
    return ()=>{
      // Best effort; the server also treats heartbeats older than 30s as stale.
      report(false);alive=false;window.clearInterval(timer);
      document.removeEventListener('visibilitychange',sync);
      window.removeEventListener('focus',sync);
      window.removeEventListener('blur',hide);
      window.removeEventListener('pagehide',hide);
    };
  },[conversation?.id]);

  const draft = useChatDraft();
  const setText = draft.set;
  const [search, setSearch] = useState("");
  const enterGuard = useRef(createEnterSendGuard());
  const [previewState, setPreviews] = useState<{scope: string; rows: Record<string, ChatPreview>}>({scope: "", rows: {}});
  const [error, setError] = useState("");
  const [localBusy, setBusy] = useState(false);
  const generationTask=useGenerationTask(conversation?.id);
  const [leaseClock,setLeaseClock]=useState(Date.now());
  const remotePending=!!conversation?.sendingToken&&!runningTask(generationTask)&&(conversation.sendingUntil??0)>leaseClock;
  const busy=localBusy||runningTask(generationTask)||remotePending;
  const taskMatches=!!conversation&&generationTask?.timelineId===conversation.activeTimelineId&&generationTask?.epoch===(conversation.timelineEpoch??0);
  const failedTasks=useGenerationFailures(conversation?.id);
  const visibleFailures=useMemo(()=>{
    const ids=new Set(messages.map(m=>m.id));
    return failedTasks.filter(f=>f.timelineId===conversation?.activeTimelineId&&f.epoch===(conversation?.timelineEpoch??0)&&(!f.messageId||ids.has(f.messageId)));
  },[failedTasks,conversation?.activeTimelineId,conversation?.timelineEpoch,messages]);
  const failuresByMessage=useMemo(()=>{
    const groups=new Map<string,typeof visibleFailures>();
    for(const f of visibleFailures)if(f.messageId){const list=groups.get(f.messageId)||[];list.push(f);groups.set(f.messageId,list);}
    return groups;
  },[visibleFailures]);
  useEffect(()=>{setLeaseClock(Date.now());const until=conversation?.sendingUntil;if(!until)return;const timer=setTimeout(()=>setLeaseClock(Date.now()),Math.max(0,until-Date.now()+1));return()=>clearTimeout(timer);},[conversation?.id,conversation?.sendingToken,conversation?.sendingUntil]);
  const [savingMessage, setSavingMessage] = useState(false);
  const [attachmentOpen,setAttachmentOpen]=useState(false);
  const [qqManualSyncBusy,setQqManualSyncBusy]=useState(false);
  const manualQqSync=async()=>{
    const target=conversation;
    const stableId=localStorage.getItem('claudia-qq-stable-sync-id');
    if(!target||target.mode!=='daily'||target.worldId||!stableId){setError('请先在 QQ 设置中确认绑定固定用户 ID');return;}
    if(qqManualSyncBusy)return;
    setQqManualSyncBusy(true);setError('');
    try{
      const bindings=await listQqCloudBindings();
      const matching=bindings.filter(b=>b.status==='connected'&&b.character_id===target.characterId&&b.stable_sync_id===stableId);
      const latest=newestQqBinding(matching);
      if(!latest)throw Error('此角色尚未确认 QQ 绑定');
      const added=await syncQqDailyConversation(target.id,latest.id,true);
      if(added>0)await refresh(target.id,true);
      window.alert(added>0?'QQ 记录本次新增 '+added+' 条消息；如仍有历史积压，前台自动同步会继续处理。':'本次没有导入新消息。可能已同步过，或同步断点之后没有新记录；云端历史数量不等于本次新增数量。');
    }catch(e){setError(e instanceof Error?e.message:'QQ 记录同步失败');}
    finally{setQqManualSyncBusy(false);}
  };
  const imageDraft=useImageDraft(conversation,draft.get,setText,setError);
  const [replyPresentation,setReplyPresentation]=useState<{sequence:number;conversationId:string;known:Map<string,Message>}|null>(null);
  const [configs, setConfigs] = useState<ApiConfig[]>([]);
  const [variants, setVariants] = useState<Record<string, MessageVariant[]>>(
    {},
  );
  const [menuId, setMenuId] = useState<string | null>(null);
  const [selection,setSelection]=useState<MessageSelection>();
  const [menuPath,setMenuPath]=useState<import('./chatService').ExpectedPath>();
  const [replyTo,setReplyTo]=useState<MessageQuote|null>(null);
  useEffect(()=>{setReplyTo(q=>q&&(!conversation||q.conversationId!==conversation.id||q.epoch!==(conversation.timelineEpoch??0)||(conversation.activeTimelineId&&q.timelineId!==conversation.activeTimelineId))?null:q);},[conversation?.id,conversation?.activeTimelineId,conversation?.timelineEpoch]);
  const [previewVariant, setPreviewVariant] = useState<
    MessageVariant | undefined
  >();
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [management, setManagement] = useState(false);
  const [requests,setRequests] = useState(false);
  useEffect(()=>{if(menuId&&!messages.some(m=>m.id===menuId)){setMenuId(null);setSelection(undefined);setPreviewVariant(undefined);}},[menuId,messages]);
  const activeConversation = useRef<string | null>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const lastHistoryScrollTop = useRef<number | null>(null);
  const refreshTicket = useRef(0);
  const refreshFlight=useRef<{id:string;promise:Promise<void>;dirty:boolean;scroll:boolean}|null>(null);
  const visiblePath = useRef<{conversationId:string;timelineId?:string;epoch:number}|null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(()=>observeComposerDebug(),[]);
  const followBottom = useRef(true);
  // Open latch: from the tap until the open refresh settles, every staged
  // paint (cached prefix, newest 12, newest 36) lands at the bottom.
  // Scroll events fired by those layout changes must not cancel the
  // intent; only a real user gesture (wheel/touchmove) or explicit
  // navigation away from the tail (which clears followBottom) does.
  const openScrollPending = useRef(false);
  const readingAnchor=useRef<string|null>(null);
  const [bottomPanel,setBottomPanel]=useState<ChatBottomPanel>("none");
  const onBubbleReveal=useCallback(()=>{if(followBottom.current && historyRef.current)historyRef.current.scrollTop=historyRef.current.scrollHeight;},[]);
  const preserveTop = useRef<number | null>(null);
  const historyWindow=useChatHistoryWindow(messages,historyRef,conversation?.id,followBottom,readingAnchor);
  const [feedback, setFeedback] = useState("");
  const taskSequence = useRef(0);
  const scrollRequested = useRef(false);
  const pending = useRef<AbortController | null>(null);
  // Optimistic send: the user's bubble paints in the same frame as the tap,
  // before the save transaction (projection commit) and the history refresh
  // finish. The provisional row is replaced by the real saved message on the
  // next refresh; a failed save withdraws it and restores the draft.
  const pendingOptimistic = useRef<Message | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const world = worldId ? s.worlds.find((w) => w.id === worldId) : undefined;
  const character = s.characters.find(
    (c) => c.id === conversation?.characterId,
  );
  const displayName = conversation?.chatSettings?.remark || chatDisplayName(character);
  const savedScroll = useRef<number | null>(null);
  const jumpTo = useRef<string | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(()=>()=>clearTimeout(highlightTimer.current),[]);
  useLayoutEffect(()=>{
    if(management || !historyRef.current)return;
    const history=historyRef.current;
    if(jumpTo.current){
      const targetId=jumpTo.current;
      const index=messages.findIndex(m=>m.id===targetId);
      if(index>=0&&(index<historyWindow.start||index>=historyWindow.end)){
        followBottom.current=false;
        historyWindow.reveal(index);
        return;
      }
      const target=Array.from(history.querySelectorAll<HTMLElement>("[data-message-id]")).find(el=>el.dataset.messageId===targetId);
      if(target){history.scrollTop+=target.getBoundingClientRect().top-history.getBoundingClientRect().top-history.clientHeight/3;history.querySelectorAll(".chat-message-highlight").forEach(el=>el.classList.remove("chat-message-highlight"));target.classList.add("chat-message-highlight");clearTimeout(highlightTimer.current);highlightTimer.current=setTimeout(()=>target.classList.remove("chat-message-highlight"),2400);followBottom.current=false;}
      jumpTo.current=null;savedScroll.current=null;
    }
    else if(savedScroll.current!==null){history.scrollTop=savedScroll.current;savedScroll.current=null;}
  },[management,historyWindow.start,historyWindow.end,messages]);
  const pendingQuoteJump=useRef<{id:string;part:BubblePart;quote?:MessageQuote}|null>(null);
  function locateQuote(id:string,part:BubblePart,quote?:MessageQuote){
    if(!messages.some(m=>m.id===id)&&displayHasMore.current){
     pendingQuoteJump.current={id,part,quote};
     void loadQuoteHistory(activeConversation.current!,id).catch(()=>{pendingQuoteJump.current=null;setFeedback('无法定位原消息。');});
     return;
    }
    const index=messages.findIndex(m=>m.id===id);
    if(index<0){setFeedback('原消息已删除或不在当前分支。');return;}
    if(index<historyWindow.start||index>=historyWindow.end){
      pendingQuoteJump.current={id,part,quote};
      followBottom.current=false;
      historyWindow.reveal(index);
      return;
    }
    scrollToQuote(id,part,quote);
  }
  function scrollToQuote(id:string,part:BubblePart,quote?:MessageQuote){
    if(quote&&conversation&&!quotedMessage(quote,messages,conversation)){setFeedback('原消息已删除、版本变化或不在当前分支。');return;}
    const history=historyRef.current;if(!history)return;
    readingAnchor.current=id;
    const group=Array.from(history.querySelectorAll<HTMLElement>('[data-message-id]')).find(el=>el.dataset.messageId===id);
    const target=group&&Array.from(group.querySelectorAll<HTMLElement>('[data-bubble-key]')).find(el=>el.dataset.bubbleKey===partKey(part));
    if(!target){setFeedback('无法定位引用消息。');return;}
    followBottom.current=false;scrollRequested.current=false;preserveTop.current=null;
    history.scrollTop+=target.getBoundingClientRect().top-history.getBoundingClientRect().top-history.clientHeight/3;
    history.querySelectorAll('.chat-message-highlight').forEach(el=>el.classList.remove('chat-message-highlight'));target.classList.add('chat-message-highlight');clearTimeout(highlightTimer.current);highlightTimer.current=setTimeout(()=>target.classList.remove('chat-message-highlight'),2400);
  }
  useLayoutEffect(()=>{
    const target=pendingQuoteJump.current;
    if(!target)return;
    const index=messages.findIndex(m=>m.id===target.id);
    if(index<0)return; // Wait for the asynchronously loaded target.
    if(index<historyWindow.start||index>=historyWindow.end){
      followBottom.current=false;
      historyWindow.reveal(index);
      return;
    }
    pendingQuoteJump.current=null;
    scrollToQuote(target.id,target.part,target.quote);
  },[messages,historyWindow.start,historyWindow.end]);
  const userIdentity = identityFor(s.theme, conversation?.mode === "world" ? `world:${conversation.worldId}` : "daily");
  const userAvatar = s.assets.find(a=>a.id===userIdentity.avatar)?.data;
  const avatarSrc = s.assets.find((a) => a.id === character?.avatar)?.data;
  useChatViewport(!!conversation, inputRef, () => {
    if (followBottom.current && historyRef.current)
      historyRef.current.scrollTop = historyRef.current.scrollHeight;
  });
  const characters = worldId
    ? s.characters.filter((c) =>
        s.worldProfiles.some(
          (p) => p.worldId === worldId && p.characterId === c.id,
        ),
      )
    : s.characters.filter(isDailyFriend);
  const applications = !worldId ? s.characters.filter(c=>c.dailyFriendship?.status==='pending'&&c.dailyFriendship.application) : [];
  useEffect(()=>{setRequests(false);},[worldId]);
  useEffect(()=>{const handle=()=>{const target=takeChatOpen(worldId);if(target)void open(target.characterId);};handle();window.addEventListener(openChatEvent,handle);return()=>window.removeEventListener(openChatEvent,handle);},[worldId]);
  useEffect(()=>conversation?markVisibleChat(conversation.id):undefined,[conversation?.id]);
  useEffect(()=>{
    if(worldId || conversation)return;
    let active=true;
    void checkDailyFriendApplications().then(()=>{if(active)return s.reload();}).catch(()=>{if(active)setError('好友申请资格检查失败，请稍后重试。');});
    return()=>{active=false;};
  },[worldId,!!conversation]);
  const characterIds = JSON.stringify(characters.map(c => c.id));
  const previewScope = JSON.stringify([worldId ?? null, characterIds]);
  const previews = previewState.scope === previewScope ? previewState.rows : {};
  const query = search.trim().toLocaleLowerCase();
  const orderedCharacters = orderChatCharacters(characters, previews);
  const displayedCharacters = !worldId && query ? orderedCharacters.filter(c=>`${previews[c.id]?.remark || c.name} ${c.name} ${previews[c.id]?.content || ""}`.toLocaleLowerCase().includes(query)) : orderedCharacters;
  useEffect(()=>{setSearch("");enterGuard.current.reset();},[worldId]);
  useEffect(() => {
    if (conversation) return;
    // Warm the timeline projection while the list is visible, so tapping a
    // chat finds its proof ready. Read-only and throttled.
    warmTimelineProjections();
    // Keep the last successful preview while refreshing; the list must remain
    // navigable even if a single IndexedDB observation fails.
    setPreviews(state=>state.scope===previewScope?state:{scope:previewScope,rows:{}});
    let active=true;
    let generation=0;
    const subscription = liveQuery(() => chatListPreviews(characters.map(c => c.id), worldId))
      .subscribe({
        next: rows => {
          if(!active)return;
          generation++;
          setPreviews(state=>state.scope===previewScope?{scope:previewScope,rows:{...state.rows,...rows}}:state);
          setError(current=>current==="无法读取聊天预览，请稍后重试。"?"":current);
        },
        error: error => {
          if(!active)return;
          console.warn("Chat preview observation failed; retaining previous rows",error);
          // The preview is optional display data, not a navigation failure.
          // Keep existing rows and allow the user to open the conversation.
        },
      });
    return () => {active=false;subscription.unsubscribe();};
  }, [characterIds, worldId, conversation?.id]);
  const appliedSnapshot=useRef<{key:string;revision:number;rows:Message[]}|null>(null);
  const displayCursor=useRef<string|undefined>(undefined);
  const displayHasMore=useRef(false);
  const displayPaging=useRef(false);
  const displayPagingFlight=useRef<{done:Promise<void>}|null>(null);
  function beginDisplayPaging(){
   let resolve=()=>{};const owner={done:new Promise<void>(finish=>{resolve=()=>finish();})};
   displayPagingFlight.current=owner;displayPaging.current=true;
   return ()=>{if(displayPagingFlight.current===owner){displayPagingFlight.current=null;displayPaging.current=false;}resolve();};
  }
  async function loadOlderDisplayMessages(){
   const id=activeConversation.current;
   if(!id||displayPaging.current||!displayHasMore.current)return;
   const finishPaging=beginDisplayPaging();
   const scope=visiblePath.current;
   const cursor=displayCursor.current;
   // A refresh of the same branch must not invalidate an older-page read.
   // Validate the active path and cursor after the await instead.
   try{
    const page=await readTimelineDisplayPage(id,36,cursor,true);
    if(activeConversation.current!==id||visiblePath.current?.timelineId!==scope?.timelineId||visiblePath.current?.epoch!==scope?.epoch||displayCursor.current!==cursor)return;
    displayCursor.current=page.nextCursor;
    displayHasMore.current=page.hasMore;
    if(!page.rows.length)return;
    // Let the virtualized history anchor the first visible bubble before
    // prepending. Scroll-height arithmetic races React layout on iOS.
    historyWindow.beforeChange();
    const previousRows=appliedSnapshot.current?.rows??[];
    const existing=new Set(previousRows.map(m=>m.id));
    const combined=[...page.rows.filter(m=>!existing.has(m.id)),...previousRows];
    if(appliedSnapshot.current)appliedSnapshot.current={...appliedSnapshot.current,rows:combined};
    setMessages(combined);
   }catch{if(activeConversation.current===id)setError('读取更早消息失败，请重试。');}
   finally{finishPaging();}
  }
  // Quote navigation must not materialize the entire chat in one read.
  // Fetch bounded pages and stop as soon as the referenced message is found.
  async function loadQuoteHistory(id:string,targetId:string,silent=false){
   // Explicit navigation waits for the current page owner instead of dropping
   // the user's request while automatic upward paging is still reading.
   const navigation=taskSequence.current;
   while(displayPaging.current){const flight=displayPagingFlight.current;if(!flight)return;await flight.done;}
   if(activeConversation.current!==id||taskSequence.current!==navigation||!mounted.current)return;
   const finishPaging=beginDisplayPaging();
   const scope=visiblePath.current;
   const originalCursor=displayCursor.current;
   let cursor=originalCursor,hasMore=displayHasMore.current;
   const previousKey=appliedSnapshot.current?.key;
   const chunks:Message[][]=[];
   const alreadyLoaded=appliedSnapshot.current?.rows.some(row=>row.id===targetId);
   try{
    while(hasMore&&!alreadyLoaded){
     const page=await readTimelineDisplayPage(id,120,cursor,true);
     if(activeConversation.current!==id||taskSequence.current!==navigation||
        visiblePath.current?.timelineId!==scope?.timelineId||
        visiblePath.current?.epoch!==scope?.epoch||
        appliedSnapshot.current?.key!==previousKey||
        displayCursor.current!==originalCursor) return;
     chunks.push(page.rows);
     cursor=page.nextCursor;hasMore=page.hasMore;
     if(page.rows.some(m=>m.id===targetId)||!hasMore)break;
     // Allow scrolling, typing and paint between database pages.
     await new Promise<void>(resolve=>setTimeout(resolve,0));
    }
    if(activeConversation.current!==id||taskSequence.current!==navigation||
       appliedSnapshot.current?.key!==previousKey)return;
    displayCursor.current=cursor;
    displayHasMore.current=hasMore;
    const previousRows=appliedSnapshot.current?.rows??[];
    const seen=new Set(previousRows.map(m=>m.id));
    const gathered=chunks.reverse().flat();
    const combined=[...gathered.filter(m=>!seen.has(m.id)),...previousRows];
    const found=combined.some(row=>row.id===targetId);
    if(silent&&found){followBottom.current=false;jumpTo.current=targetId;}
    if(gathered.length||silent&&found){
     historyWindow.beforeChange();
     if(appliedSnapshot.current)appliedSnapshot.current={...appliedSnapshot.current,rows:combined};
     setMessages(combined);
    }
    if(!found){
     pendingQuoteJump.current=null;
     if(readingAnchor.current===targetId)readingAnchor.current=null;
     if(!silent)setFeedback('原消息已删除或不在当前分支。');
    }
   }finally{finishPaging();}
  }
  async function loadSnapshot(id:string,scroll=false){
   // Keep explicit reference navigation across edits/branch restores. Native
   // short-history scroll events must not turn that reading intent into tail-follow.
   const ticket=++refreshTicket.current,revision=chatDataRevision();const previous=appliedSnapshot.current;
   const data=await db.transaction('r',[db.conversations,db.messages,db.messageVariants,db.timelines,db.pathNodes],async()=>{const current=await db.conversations.get(id);if(!current)return null;const timeline=current.activeTimelineId?await db.timelines.get(current.activeTimelineId):undefined;
    const key=JSON.stringify([db.name,id,current.activeTimelineId,current.timelineEpoch,timeline?.headNodeId,timeline?.revision]);
    if(previous?.key===key&&previous.revision===revision)return {current,key,rows:previous.rows};
    // The chat display always uses a bounded page. Never fall back to
    // activeMessages(): that materializes the entire history on refresh.
    const page=await readTimelineDisplayPage(id,36);
    const incoming=page.rows;
    // Only the newest page can overlap a refresh. Avoid indexing every
    // previously paged-in bubble when the user has a long open chat.
    const old=new Map(previous?.rows.slice(-72).map(m=>[m.id,m])??[]);
    const rows=incoming.map(m=>{const before=old.get(m.id);return before&&dataEqual(before,m)?before:m;});
    // Retain older loaded pages only when the previous head is a verified
    // ancestor of the new head. Appends preserve immutable history; edits,
    // deletes and branch changes do not.
    const oldKey=previous?.key?JSON.parse(previous.key):null;
    const samePath=!!oldKey&&oldKey[0]===db.name&&oldKey[1]===id&&oldKey[2]===current.activeTimelineId&&oldKey[3]===current.timelineEpoch;
    let appendOnly=false;
    if(samePath&&previous?.rows.length&&timeline?.headNodeId&&oldKey[4]){
     if(timeline.headNodeId===oldKey[4])appendOnly=true;
     else {
      let nodeId:string|undefined=timeline.headNodeId;
      const visited=new Set<string>();
      // A refresh normally adds only one or two bubbles. A large rewrite
      // or an unverified path discards cached older pages safely.
      for(let steps=0;nodeId&&steps<72;steps++){
       if(nodeId===oldKey[4]){appendOnly=true;break;}
       if(visited.has(nodeId))break;
       visited.add(nodeId);
       const node: ConversationPathNode | undefined = await db.pathNodes.get(nodeId);
       if(!node||node.conversationId!==id)break;
       nodeId=node.parentNodeId;
      }
     }
    }
    if(appendOnly&&previous){
     const seen=new Set(rows.map(m=>m.id));
     const older=previous.rows.filter(m=>!seen.has(m.id));
     return {current,key,rows:[...older,...rows],page,appendOnly};
    }
    return {current,key,rows,page,appendOnly:false};
   });if(ticket!==refreshTicket.current||!data||!mounted.current||activeConversation.current!==id)return;
   const {current,key}=data;
   // An older page may finish while this refresh is reading. Keep that
   // newer in-memory page instead of overwriting it with the stale snapshot.
   let rows=data.rows;
   const latest=appliedSnapshot.current;
   if('appendOnly' in data&&data.appendOnly&&previous&&latest&&
      latest.key===previous.key&&latest.rows.length>previous.rows.length){
    const seen=new Set(rows.map(m=>m.id));
    rows=[...latest.rows.filter(m=>!seen.has(m.id)),...rows];
   }
   if('page' in data&&data.page){
    // A head refresh must not rewind the paging cursor after older pages
    // were loaded. Reset only on an actual timeline/epoch change.
    const previousScope=previous?.key?JSON.parse(previous.key):null;
    const samePath=!!previousScope&&previousScope[0]===db.name&&previousScope[1]===id&&previousScope[2]===current.activeTimelineId&&previousScope[3]===current.timelineEpoch;
    if(!samePath||!data.appendOnly||!displayCursor.current){
     displayCursor.current=data.page.nextCursor;
     displayHasMore.current=data.page.hasMore;
    }
   }
   if(visiblePath.current?.conversationId===id&&visiblePath.current.timelineId!==current.activeTimelineId&&(!pending.current||pending.current.signal.aborted))setReplyPresentation(null);
   visiblePath.current={conversationId:id,timelineId:current.activeTimelineId,epoch:current.timelineEpoch??0};
   setConversation(before=>dataEqual(before,current)?before:current);
   // Replace the optimistic bubble with the real saved message once it is
   // in the refreshed rows; keep the provisional row on screen while the
   // save is still in flight so the bubble never flickers away. The
   // provisional row is display-only: it never enters the stored snapshot.
   let displayRows=rows;
   const optimistic=pendingOptimistic.current;
   if(optimistic&&optimistic.conversationId===id){
    const saved=rows.some(m=>m.id!==optimistic.id&&m.role==='user'&&m.content===optimistic.content&&m.createdAt>=optimistic.createdAt-1000);
    if(saved)pendingOptimistic.current=null;
    else displayRows=[...rows,optimistic];
   }
   appliedSnapshot.current={key,revision,rows};
   if(previous?.rows!==rows||displayRows!==rows){historyWindow.beforeChange();preserveTop.current=null;setMessages(displayRows);}
   // Scroll intent must survive a coalesced refresh whose rows are
   // unchanged (key+revision early return after an earlier scroll=false
   // round already painted): request it for the next paint and, since
   // the DOM already shows these rows, apply it now as well.
   if(scroll&&followBottom.current){scrollRequested.current=true;const el=historyRef.current;if(el)el.scrollTop=el.scrollHeight;}
   // A coalesced refresh may cancel an older quote read. Keep the latest
   // reading intent until its source is loaded, even when only metadata changed.
   const pendingAnchor=pendingQuoteJump.current,anchorId=pendingAnchor?.id??readingAnchor.current;
   if(anchorId&&!rows.some(row=>row.id===anchorId)&&displayHasMore.current){
    followBottom.current=false;
    await loadQuoteHistory(id,anchorId,!pendingAnchor);
   }
  }
  function refresh(id:string,scroll=false):Promise<void> {
    // Coalesce overlapping UI refreshes. Database liveQuery, navigation and
    // send completion must not start competing full display reads.
    const existing=refreshFlight.current;
    if(existing?.id===id){existing.dirty=true;existing.scroll ||=scroll;return existing.promise;}
    const flight:{id:string;promise:Promise<void>;dirty:boolean;scroll:boolean}={id,promise:Promise.resolve(),dirty:false,scroll};
    refreshFlight.current=flight;
    flight.promise=(async()=>{
      try{
        do{
          flight.dirty=false;
          const shouldScroll=flight.scroll;
          flight.scroll=false;
          await loadSnapshot(id,shouldScroll);
        }while(flight.dirty&&activeConversation.current===id&&mounted.current);
      }finally{if(refreshFlight.current===flight)refreshFlight.current=null;}
    })();
    return flight.promise;
  }
  useEffect(()=>{
    const id=conversation?.id;if(!id)return;
    const subscription=liveQuery(async()=>{const c=await db.conversations.get(id);return {c,t:c?.activeTimelineId?await db.timelines.get(c.activeTimelineId):undefined};}).subscribe({
      next:({c})=>{if(activeConversation.current!==id)return;if(!c){leaveConversation();return;}void refresh(id,followBottom.current).catch(()=>{if(activeConversation.current===id)setError("时间线路径读取失败，请检查本地数据。");});},
      error:()=>setError("无法订阅当前时间线，请刷新后重试。"),
    });return()=>subscription.unsubscribe();
  },[conversation?.id]);
  useEffect(() => {
    mounted.current = true;
    void db.apiConfigs
      .toArray()
      .then(setConfigs)
      .catch(() => setError("无法读取 API 配置。"));
    return () => {
      mounted.current = false;
      ++taskSequence.current;
      // Navigation detaches this view; the application task retains its request.
      pending.current = null;
      activeConversation.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const history = historyRef.current;
    if (!history) return;
    if (openScrollPending.current && followBottom.current) {
      // Open latch: each staged paint lands at the bottom. Explicit
      // navigation (quote jump, menu) clears followBottom and wins.
      history.scrollTop = history.scrollHeight;
      scrollRequested.current = false;
    } else if (scrollRequested.current) {
      // Honor a pending request only while tail-follow intent is alive;
      // a leftover from a coalesced refresh must not yank the user back
      // after they scrolled up to read.
      if (followBottom.current) history.scrollTop = history.scrollHeight;
      scrollRequested.current = false;
    } else if (preserveTop.current !== null) {
      history.scrollTop = preserveTop.current;
      preserveTop.current = null;
    }
  }, [messages, busy]);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 4000);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function open(id: string) {
    const navigation = ++taskSequence.current;
    // Hold the chat-open gate from the tap until the first full history
    // paint settles: no background sync/summary/scheduler work may start
    // while the user waits for their messages, and in-flight automation
    // stops at its next checkpoint. Released on every exit path below.
    const releaseGate = beginChatOpen();
    const finishOpening = () => {
      if (navigation === taskSequence.current) {
        setOpeningChat(false);
        openingChatRef.current = false;
        openScrollPending.current = false;
      }
      releaseGate();
    };
    setOpeningChat(true);
    openingChatRef.current=true;
    lastHistoryScrollTop.current=null;
    // Latch the scroll-to-bottom intent for the whole staged open and
    // drop scroll state left over from the previous conversation: a
    // followBottom=false from reading history elsewhere must not leak
    // into this open.
    openScrollPending.current=true;
    followBottom.current=true;
    scrollRequested.current=false;
    preserveTop.current=null;
    setError("");
    appliedSnapshot.current=null;
    displayHasMore.current=false;
    displayCursor.current=undefined;
    pendingQuoteJump.current=null;
    readingAnchor.current=null;
    setMessages([]);
    setBusy(false);setSavingMessage(false);pending.current=null;setReplyTo(null);
    setReplyPresentation(null);
    // Enter the real chat view immediately from data already in memory.
    // The list already knows the character and (for an existing chat) the
    // conversation id, and the verified timeline cache may already hold
    // this conversation's newest rows, so the first paint is the normal
    // chat interface — header, background, composer and real messages —
    // never a blank shell with an "opening" notice. Entering must not wait
    // for IndexedDB at all.
    const character=characters.find(c=>c.id===id);
    if(character){
     const previewId=previews[id]?.conversationId;
     const conversation:Conversation={
      id:previewId??`pending:${id}`,
      scopeKey:JSON.stringify([id,worldId?"world":"daily",worldId||""]),
      characterId:id,mode:worldId?"world":"daily",...(worldId?{worldId}:{}),
      createdAt:Date.now(),updatedAt:Date.now(),
     };
     setConversation(conversation);
     const cached=previewId?cachedTimelinePrefix(previewId):undefined;
     if(cached)setMessages(cached.nodes.slice(-36).map(n=>({...n.message,archived:false})));
    }
    // Let the real view paint before any IndexedDB read.
    await nextPaint();
    if (navigation !== taskSequence.current) { releaseGate(); return; }
    try {
      if(!worldId){const current=await db.characters.get(id);if(!current||!isDailyFriend(current))throw Error("此日常好友已删除，请先处理好友申请。");}
      const c = await getConversation(id, worldId);
      if (navigation !== taskSequence.current) { releaseGate(); return; }
      activeConversation.current = c.id;
      if(c.chatSettings?.proactiveUnreadAt)void db.conversations.update(c.id,{chatSettings:{...c.chatSettings,proactiveUnreadAt:undefined}});
      followBottom.current = true;
      setConversation(c);
      // First history paint: only the newest 12 rows, so the first bubbles
      // appear after a fraction of the full 36-row read. The full page
      // follows from refresh() below; nothing is skipped, only staged.
      try {
        const first = await readTimelineDisplayPage(c.id, 12);
        if (navigation === taskSequence.current && first.rows.length) {
          setMessages(first.rows);
          await nextPaint();
        }
      } catch {
        // refresh() below reports the failure; the staged read is best-effort.
      }
      if (navigation !== taskSequence.current) { releaseGate(); return; }
      void refresh(c.id, true).catch(error=>{
        if(navigation===taskSequence.current)
          setError(error instanceof Error?error.message:"读取最近聊天记录失败。");
      }).finally(finishOpening);
      void resolveApi(c).catch(e=>{
        if(navigation===taskSequence.current)
          setError(e instanceof Error?e.message:"无法读取 API。");
      });
    } catch {
      if (navigation === taskSequence.current){
        // The real view was already shown: go back to the list instead of
        // leaving a dead chat view behind.
        setConversation(null);
        setError("无法打开会话，请检查本地存储与角色关联。");
      }
      finishOpening();
    }
  }
  async function runGeneration(
    retry = false,
    target?: Message,
    allowArchive = false,
    force = false,
    flow: "ordinary"|"automatic"|"manual"|"other" = "other",
    stickerText?: string,
  ) {
    if (!conversation || ((busy || pending.current) && !force)) {recordKeyboardDebug('generation-blocked',{flow,reason:!conversation?'no-conversation':'busy',hasConversation:!!conversation,idle:!busy,noPending:!pending.current});return;}
    recordKeyboardDebug('generation-entered',{flow,idle:!busy,noPending:!pending.current});
    recordKeyboardDebug('generation-allowed',{flow,idle:!busy,noPending:!pending.current});
    const id = conversation.id;
    const view=visiblePath.current;
    const expectedPath=view?.conversationId===id?{timelineId:view.timelineId,epoch:view.epoch}:{timelineId:conversation.activeTimelineId,epoch:conversation.timelineEpoch??0};
    if (!retry && !target) {readingAnchor.current=null;followBottom.current = true;}
    pendingQuoteJump.current=null;
    const sequence = ++taskSequence.current;
    const ownsView=()=>mounted.current&&activeConversation.current===id&&sequence===taskSequence.current;
    if(retry || target || !conversation.chatSettings?.continuousSend)setReplyPresentation({sequence,conversationId:id,known:new Map(messages.filter(m=>m.role==='assistant').map(m=>[m.id,m]))});
    const previous = pending.current;
    setSavingMessage(!retry && !target && !!conversation.chatSettings?.continuousSend);
    setBusy(true);
    setError("");
    setFeedback("");
    const controller = new AbortController();
    pending.current = controller;
    const text = draft.get();
    const messageDraft = stickerText ?? text;
    const images=!retry&&!target&&stickerText===undefined?imageDraft.ids:[];
    let stored = retry || !!target;
    if (!retry && !target && stickerText===undefined) setText("");
    // Paint the user's bubble synchronously, before any IndexedDB work:
    // the save transaction (projection commit) and the history refresh can
    // take seconds on a long timeline, and the bubble must not wait for
    // them. The next refresh replaces this provisional row with the real
    // saved message; a failed save withdraws it below.
    let optimistic:Message|undefined;
    if(!retry&&!target){
     optimistic={id:`optimistic-${crypto.randomUUID()}`,conversationId:id,role:'user',content:messageDraft.trim(),...(replyTo?{replyTo}:{}),...(images.length?{attachments:images.map(assetId=>({assetId}))}:{}),createdAt:Date.now()};
     pendingOptimistic.current=optimistic;
     historyWindow.beforeChange();scrollRequested.current=true;
     setMessages(prev=>[...prev,optimistic!]);
    }
    try {
      if (force) {
        await stopGenerationTask(id);
        previous?.abort();
        await db.transaction("rw", db.conversations, async () => {
          const current=await db.conversations.get(id);
          if(!current||current.activeTimelineId!==expectedPath.timelineId||(current.timelineEpoch??0)!==expectedPath.epoch)throw Error("剧情已在其他窗口切换，请确认后重试。");
          cancelGeneration(id);await invalidateGeneration(id);
        });
      }
      if (!retry && !target && conversation.chatSettings?.continuousSend) {
        recordKeyboardDebug('message-save-start',{flow,inputFocused:document.activeElement===inputRef.current});
        await queueUserMessage(id, messageDraft, expectedPath,images,replyTo??undefined);
        recordKeyboardDebug('message-save-end',{flow,success:true,inputFocused:document.activeElement===inputRef.current});
        stored = true;
        if(ownsView()){if(stickerText===undefined)imageDraft.clear();setReplyTo(null);const finishRefresh=measureChatPhase('ui-save-refresh');await refresh(id, true);finishRefresh?.();}
      } else {
        recordKeyboardDebug('ai-start',{flow,inputFocused:document.activeElement===inputRef.current,disabled:!!inputRef.current?.disabled});
        const task=startGenerationTask({conversation,expectedPath,text:messageDraft,retry,messageId:target?.id,allowArchive,images,replyTo:!retry&&!target?replyTo??undefined:undefined},()=>{
          stored = true;
          if(ownsView()){
            if(!target&&stickerText===undefined)imageDraft.clear();
            if(!retry&&!target)setReplyTo(null);
            void refresh(id,true).catch(()=>{if(ownsView())setError("无法读取聊天记录，请检查本地存储。");});
          }
        });
        pending.current=task.controller;
        await task.done;
        if(conversation.mode==='daily'&&!conversation.worldId){
          void Promise.all([import('./privateNotesGeneration'),import('./automationQueue')]).then(([{generatePrivateNote},{enqueueAutomation}])=>enqueueAutomation('notes:'+conversation.characterId,()=>generatePrivateNote(conversation.characterId))).catch(()=>{/* Private notes must never block chat replies. */});
        }
      }
      if(retry)recordKeyboardDebug('reply-returned',{success:true});
    } catch (e) {
      if(!retry&&!target&&conversation.chatSettings?.continuousSend&&!stored)recordKeyboardDebug('message-save-end',{flow,success:false,inputFocused:document.activeElement===inputRef.current});
      // A failed save withdraws the optimistic bubble (and restores the
      // draft below); a saved message keeps its bubble through the refresh.
      // This runs even after leaving the view, so a stale provisional row
      // can never resurface on a later open.
      if(!stored&&!retry&&!target&&optimistic&&pendingOptimistic.current===optimistic){
       pendingOptimistic.current=null;
       setMessages(prev=>prev.filter(m=>m.id!==optimistic.id));
      }
      if(retry&&keyboardDebugEnabled())recordKeyboardDebug('reply-returned',{success:false,reason:e instanceof Error&&e.message==='此会话正在回复中，请稍候。'?'service-lock':e instanceof Error&&e.message==='剧情已在其他窗口切换，请确认当前消息后重试。'?'service-path':e instanceof Error&&e.message==='没有可重试的用户消息。'?'service-no-pending':'generation-failed'});
      if (ownsView()) {
        if (!stored && !retry && !target && stickerText===undefined) setText(messageDraft);
        if(getGenerationTask(id)?.status!=='failed')await retainGenerationFailure({id:crypto.randomUUID(),conversationId:id,characterId:conversation.characterId,worldId:conversation.worldId,timelineId:expectedPath.timelineId,epoch:expectedPath.epoch,startedAt:Date.now(),status:'failed',saved:stored},e);

      }
      if (force&&ownsView()) throw e;
    } finally {
      if (ownsView()) {
        await refresh(id, !target).catch(() => {
          if(ownsView())setError("无法读取聊天记录，请检查存储空间。");
        });
        if(ownsView()){
          setBusy(false);
          setSavingMessage(false);
          pending.current = null;
        }
      }
    }
  }
  const send = (retry = false, origin: "automatic"|"manual" = "manual") => {
    // The conversation is set from memory before the real record is
    // confirmed: never let a send start against the provisional conversation.
    if(openingChat)return Promise.resolve();
    const flow=retry?origin:"ordinary";
    if(!retry)recordKeyboardDebug('send-start',{flow,inputFocused:document.activeElement===inputRef.current,idle:!busy,noPending:!pending.current});
    if(retry)recordKeyboardDebug('send-true',{flow,hasConversation:!!conversation,idle:!busy,noPending:!pending.current});
    if(retry)keyboardAutoReply.cancel();
    if (!retry && ((!draft.get().trim()&&!imageDraft.ids.length) || imageDraft.processing || busy || pending.current)) return Promise.resolve();
    if(!retry)keyboardAutoReply.suppressSend();
    return runGeneration(retry,undefined,false,false,flow);
  };
  const keyboardAutoReply=useKeyboardAutoReply(inputRef,{
    conversationId:conversation?.id,
    identity:JSON.stringify([worldId,conversation?.id,conversation?.characterId]),
    epoch:conversation?.timelineEpoch??0,
    initialTimeline:!conversation?.activeTimelineId,
    savingMessage,
    scope:JSON.stringify([worldId,conversation?.id,conversation?.characterId,conversation?.activeTimelineId,conversation?.timelineEpoch]),
    enabled:!!conversation?.chatSettings?.continuousSend&&!!conversation?.chatSettings?.keyboardAutoReply,
    blocked:attachmentOpen||imageDraft.processing||management||!!menuId||!!previewVariant||showSnapshots||requests||(busy&&!savingMessage),
    canReply:()=>{
      const ready=!!conversation&&activeConversation.current===conversation.id&&visiblePath.current?.conversationId===conversation.id&&visiblePath.current.timelineId===conversation.activeTimelineId&&visiblePath.current.epoch===(conversation.timelineEpoch??0)&&!busy&&!pending.current&&messages.at(-1)?.role==='user';
      if(keyboardDebugEnabled())recordKeyboardDebug('reply-check',{canReply:ready,hasConversation:!!conversation,currentConversation:activeConversation.current===conversation?.id,pathConversation:visiblePath.current?.conversationId===conversation?.id,pathTimeline:visiblePath.current?.timelineId===conversation?.activeTimelineId,pathEpoch:visiblePath.current?.epoch===(conversation?.timelineEpoch??0),idle:!busy,noPending:!pending.current,pendingUser:messages.at(-1)?.role==='user'});
      return ready;
    },
    reply:()=>{void send(true,"automatic");},
  });
  const onGenerate = (message?: Message, allowArchive = false) =>
    runGeneration(true, message, allowArchive, true);
  async function chooseVariant(m: Message, v: MessageVariant) {
    setReplyPresentation(null);
    setSelection(undefined);
    if (v.id === m.activeVariantId) return;
    if (messages.findIndex((row) => row.id === m.id) < messages.length - 1) {
      setPreviewVariant(v);
      setMenuId(m.id);
      return;
    }
    try {
      await selectVariant(conversation!.id, m.id, v.id);
      await refresh(conversation!.id);
      setFeedback("已切换回复版本。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "版本切换失败。");
    }
  }
  function leaveConversation() {
    setOpeningChat(false);
    openingChatRef.current=false;
    openScrollPending.current=false;
    appliedSnapshot.current=null;
    pendingOptimistic.current=null;
    pendingQuoteJump.current=null;
    readingAnchor.current=null;
    setSelection(undefined);
    setPreviewVariant(undefined);
    clearTimeout(highlightTimer.current);
    setReplyPresentation(null);
    taskSequence.current++;
    activeConversation.current = null;
    visiblePath.current=null;
    // Keep in-flight generation owned by generationTasks when leaving this view.
    pending.current = null;
    setBusy(false);
    setSavingMessage(false);
    setConversation(null);
    setReplyTo(null);
    setMessages([]);
    setText("");
    setError("");
    setFeedback("");
    setManagement(false);
    setMenuId(null);
    setShowSnapshots(false);
  }
  const bubbleScope=useMemo(()=>conversation?{id:conversation.id,mode:conversation.mode,timelineEpoch:conversation.timelineEpoch}:undefined,[conversation?.id,conversation?.mode,conversation?.timelineEpoch]);
  const visibleMessages=useMemo(()=>messages.slice(historyWindow.start,historyWindow.end),[messages,historyWindow.start,historyWindow.end]);
  const messageIndex=useMemo(()=>new Map(messages.map(m=>[m.id,m])),[messages]);
  const timeLabels=useMemo(()=>chatTimeLabels(messages.slice(Math.max(0,historyWindow.start-1),historyWindow.end)),[messages,historyWindow.start,historyWindow.end]);
  useEffect(()=>{if(!conversation){setVariants({});return;}let alive=true;const id=conversation.id,ids=visibleMessages.map(m=>m.id);
   const sub=liveQuery(()=>db.messageVariants.where('messageId').anyOf(ids).filter(v=>v.conversationId===id).toArray()).subscribe({next:rows=>{if(!alive)return;const groups:Record<string,MessageVariant[]>={};for(const v of rows)(groups[v.messageId]??=[]).push(v);for(const list of Object.values(groups))list.sort((a,b)=>a.createdAt-b.createdAt||(a.id<b.id?-1:1));setVariants(old=>{for(const id of Object.keys(groups))if(dataEqual(old[id],groups[id]))groups[id]=old[id];return dataEqual(old,groups)?old:groups;});},error:()=>{if(alive)setError('无法读取回复版本，原消息保留。');}});return()=>{alive=false;sub.unsubscribe();};
  },[conversation?.id,visibleMessages]);
  // Keep expensive message bubble JSX stable while the composer text changes.
  // Include state read by message actions so menus, versions and continuations stay current.
  const historyComplete=!displayHasMore.current;
  const renderedMessages=useMemo(()=>{
    if(!conversation||!bubbleScope)return null;
    return visibleMessages.map((m) => (
              <Fragment key={m.id}>
              {timeLabels.has(m.id)&&<div className="chat-time-divider" data-chat-time-for={m.id}><time dateTime={new Date(m.createdAt).toISOString()}>{timeLabels.get(m.id)}</time></div>}
              <ChatMessage
                message={m}
                playbackKey={replyPresentation?.conversationId===conversation.id && m.role==='assistant' && (replyPresentation.known.get(m.id)?.content!==m.content || replyPresentation.known.get(m.id)?.activeVariantId!==m.activeVariantId) ? `${replyPresentation.sequence}:${m.id}:${m.activeVariantId??''}` : undefined}
                onReveal={onBubbleReveal}
                variants={variants[m.id] || noVariants}
                characterName={displayName}
                characterAvatar={avatarSrc}
                userAvatar={userAvatar}
                userName={userIdentity.name}
                conversation={bubbleScope}
                messageIndex={messageIndex}
                historyComplete={historyComplete}
                onLocate={locateQuote}
                onMenu={(selected) => {
                  followBottom.current=false;scrollRequested.current=false;preserveTop.current=historyRef.current?.scrollTop??null;
                  setSelection(selected);
                  setMenuPath({timelineId:conversation.activeTimelineId,epoch:conversation.timelineEpoch??0});
                  setReplyPresentation(null);
                  setPreviewVariant(undefined);
                  setMenuId(m.id);
                }}
                onVersion={(v) => void chooseVariant(m, v)}
              />
              {(failuresByMessage.get(m.id)||[]).map(f=><ReplyFailureNotice key={f.id} details={f.failure}/>)}
              {m.role==='assistant'&&conversation.mode==='daily' &&validInterruption(m.replyInterruption)&&<p role="status" className="hint">
                {interruptionLabel(m.replyInterruption)}
                {m.id===messages.at(-1)?.id&&!m.userEdited&&!m.bubbleDeletion&&<button type="button" className="text-button" title="会额外调用一次 API，原文保留。" disabled={busy} onClick={()=>{
                  if(busy)return;
                  setError('');
                  try{const task=startGenerationTask({conversation,expectedPath:{timelineId:conversation.activeTimelineId,epoch:conversation.timelineEpoch??0},text:'',retry:false,continuationId:m.id,images:[]});void task.done.catch(()=>{});}catch(e){setError(e instanceof Error?e.message:'续接未发起。');}
                }}>继续生成</button>}
              </p>}
              </Fragment>
            ));
  },[
    messages,messageIndex,historyComplete,visibleMessages,timeLabels,replyPresentation,variants,displayName,avatarSrc,userAvatar,
    userIdentity.name,conversation,bubbleScope,onBubbleReveal,failuresByMessage,busy
  ]);
  if(requests && !worldId && !conversation)return <div className="chat-hub-new-contacts"><button className="message-action" onClick={()=>s.set({activeApp:'角色管理'})}>添加联系人（角色管理）</button><FriendRequests characters={applications} onClose={()=>setRequests(false)}/></div>;
  const listContent=(<>
          {displayedCharacters.map((c) => (
            <button
              className="chat-list-row"
              aria-label={`${previews[c.id]?.remark || c.name} 开始 / 继续聊天`}
              key={c.id}
              onClick={() => void open(c.id)}
            >
              <MessageAvatar src={s.assets.find(a => a.id === c.avatar)?.data} name={c.name}/>
              <span className="chat-list-info"><strong>{previews[c.id]?.remark || c.name}{previews[c.id]?.pinned && <small className="chat-pinned-label"> · 置顶</small>}</strong><span className="chat-list-preview">{previews[c.id]?.content || "开始聊天"}</span></span>
              {previews[c.id]?.createdAt !== undefined && <time dateTime={new Date(previews[c.id].createdAt!).toISOString()}>{chatPreviewTime(previews[c.id].createdAt!)}</time>}
            </button>
          ))}
          {!!characters.length && !displayedCharacters.length && <p className="empty">没有匹配的聊天</p>}
          {!characters.length && (
            <div className="card">
              <p>
                {worldId
                  ? "请先在此世界关联角色。"
                  : s.characters.length ? "暂无日常好友。已删除好友的角色资料和历史仍保留，不会自动恢复关系。" : "还没有角色。无需创建世界即可创建基础角色并开始日常聊天。"}
              </p>
              <button
                className="primary"
                onClick={() => s.set({ activeApp: "角色管理" })}
              >
                管理角色
              </button>
            </div>
          )}
  </>);
  if(!conversation&&!worldId)return <ChatHub characters={characters} applications={applications.length} onOpen={id=>void open(id)} onRequests={()=>setRequests(true)} chats={<>
    <label className="chat-search"><Search size={20} aria-hidden="true"/><input type="search" aria-label="搜索聊天" placeholder="搜索聊天…" value={search} onChange={e=>setSearch(e.target.value)} autoComplete="off"/>{search&&<button type="button" aria-label="清空聊天搜索" onClick={()=>setSearch('')}><X size={18}/></button>}</label>
{applications.length>0&&<button className="friend-requests-entry" onClick={()=>setRequests(true)}>新的好友申请 <span>{applications.length}</span></button>}{listContent}{error&&<p role="alert">{error}</p>}</>}/>;
  return (
    <div className={`chat-app ${conversation ? "chat-immersive" : ""} ${conversation?.chatSettings?.background ? 'chat-custom-background' : ''}`} style={conversation?.chatSettings?.background?.kind==='color'?{background:conversation.chatSettings.background.color}:conversation?.chatSettings?.background?.kind==='image'?{'--chat-background-image':`linear-gradient(var(--theme-chat-image-wash,rgba(243,245,236,.4)),var(--theme-chat-image-wash,rgba(243,245,236,.4))),url("${s.assets.find(a=>a.id===(conversation.chatSettings?.background?.kind==='image'?conversation.chatSettings.background.assetId:undefined))?.data || ''}")`} as CSSProperties:undefined}>
      {!conversation && <h2 className="chat-list-title">聊天</h2>}
      {!conversation && !worldId && <label className="chat-search"><Search size={20} aria-hidden="true"/><input type="search" aria-label="搜索聊天" placeholder="搜索聊天…" value={search} onChange={e=>setSearch(e.target.value)} autoComplete="off"/>{search && <button type="button" aria-label="清空聊天搜索" onClick={()=>setSearch("")}><X size={18}/></button>}</label>}
      {!conversation && !worldId && applications.length>0 && <button className="friend-requests-entry" onClick={()=>setRequests(true)}>新的好友申请 <span>{applications.length}</span></button>}
      {!conversation && worldId && <p className="chat-world-caption">世界聊天 · {world?.name || "世界不存在"}</p>}
      {!conversation ? (
        <>
{listContent}        </>
      ) : (
        <>
          <div className="chat-view" hidden={management}>
          <nav className="chat-nav" aria-label="当前会话导航">
            <button aria-label="返回角色列表" onClick={leaveConversation}>
              <ChevronLeft size={24} />
            </button>
            <div className="chat-nav-heading"><span
              className="chat-nav-title"
              role="heading"
              aria-level={1}
              title={displayName}
            >
              {displayName}
            </span>{busy&&<ReplyPending/>}</div>
            <button aria-label="会话管理" onClick={() => {setReplyPresentation(null);savedScroll.current=historyRef.current?.scrollTop ?? 0;setManagement(true);}}>
              <MoreHorizontal size={23} />
            </button>
          </nav>
          <div
            ref={historyRef}
            className="chat-history"
            aria-label="当前会话消息"
            onWheel={()=>{readingAnchor.current=null;openScrollPending.current=false;}}
            onTouchMove={()=>{readingAnchor.current=null;openScrollPending.current=false;}}
            onScroll={(e) => {
              const el = e.currentTarget;
              // While the open latch holds, scroll events come from the
              // staged paints themselves; recomputing followBottom from
              // them would cancel the scroll-to-bottom intent before the
              // final paint. A real gesture clears the latch first (see
              // onWheel/onTouchMove), so user scrolling still wins.
              if (!openScrollPending.current) {
                followBottom.current =
                  !readingAnchor.current && el.scrollHeight - el.scrollTop - el.clientHeight < 64;
                if (!followBottom.current) scrollRequested.current = false;
              }
              historyWindow.onScroll();
              const previousTop=lastHistoryScrollTop.current;
              const scrollingUp=previousTop!==null && el.scrollTop<previousTop-2;
              lastHistoryScrollTop.current=el.scrollTop;
              // Prefetch roughly two screens before the top, but only on real
              // upward movement: initial mount and scroll anchoring must not
              // cascade through the entire history.
              if(!openScrollPending.current && scrollingUp && el.scrollTop < Math.max(320, el.clientHeight * 1.75) &&
                 displayHasMore.current && !displayPaging.current) {
                void loadOlderDisplayMessages();
              }
            }}
          >
            {displayHasMore.current&&(
              <div className="chat-history-load-more">
                <button type="button" className="chat-history-load-capsule" onClick={()=>void loadOlderDisplayMessages()}>
                  点击查看历史记录
                </button>
              </div>
            )}
            {!messages.length && !openingChat && (
              <p className="hint">这是一个独立会话。说一句话，开始新的交流。</p>
            )}
            <div data-history-spacer="" aria-hidden="true" style={{height:historyWindow.top,padding:0,margin:0,border:0,flexShrink:0,pointerEvents:'none'}}/>
            {renderedMessages}
            <div data-history-spacer="" data-history-bottom="" aria-hidden="true" style={{height:historyWindow.bottom,padding:0,margin:0,border:0,flexShrink:0,pointerEvents:'none'}}/>
            {remotePending&&<p role="status">请求状态待确认：可能仍在其他窗口处理中。可等待，或停止后手动重试；不会自动重复请求。</p>}
            {!busy&&conversation.sendingToken&&!runningTask(generationTask)&&<p role="status">上次请求尚未确认完成，可能已中断；不会自动重发。请确认后手动重试。</p>}
            {visibleFailures.filter(f=>!f.messageId).map(f=><ReplyFailureNotice key={f.id} details={f.failure}/>)}
            {!busy&&!error&&taskMatches&&generationTask?.status==='stopped'&&<p role="status">{generationTask.error}</p>}
            <div ref={bottom} />
          </div>
          <div className="chat-footer">
            {feedback && (
              <p role="status" className="chat-feedback">
                {feedback}
              </p>
            )}
            {error && !busy && (
              <div className="chat-error" role="alert">
                <button
                  className="chat-error-dismiss"
                  aria-label="关闭聊天错误"
                  onClick={() => setError("")}
                >
                  ×
                </button>
                {error}
                <button onClick={() => s.set({ activeApp: "AI / API 设置" })}>
                  打开 AI / API 设置
                </button>
              </div>
            )}
            {replyTo&&<div className="chat-quote-draft" aria-label="引用预览"><span><strong>{replyTo.role==='user'?userIdentity.name:displayName}</strong><small>{quoteSummary(replyTo)}</small></span><button type="button" aria-label="取消引用" onClick={()=>setReplyTo(null)}><X size={18}/></button></div>}
            {imageDraft.ids.length>0&&<div className="chat-pending-images" aria-label="待发送图片">{imageDraft.ids.map(id=><div key={id}><StoredImage id={id}/><button type="button" aria-label="移除待发送图片" disabled={busy||imageDraft.processing} onClick={()=>void imageDraft.remove(id,draft.get())}>×</button></div>)}<small>最多3张；大图缩至1600px，单张≤1.5MB，请使用支持视觉输入的模型。{imageDraft.processing?'处理中…':''}{imageDraft.notice}</small></div>}
            <form
              className="chat-compose chat-compose-double"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >

              <div className="chat-input-wrap">
              <ChatDraftInput
                draft={draft}
                inputRef={inputRef}
                rows={1}
                aria-label="聊天消息"
                placeholder="说点什么…"
                enterKeyHint={conversation.chatSettings?.continuousSend ? "send" : undefined}
                disabled={openingChat || (busy && !savingMessage)}
                onFocus={()=>setBottomPanel("none")}
                onDraft={next=>{if(!busy && imageDraft.ids.length>0)imageDraft.caption(next);}}
                onCompositionStart={()=>enterGuard.current.start()}
                onCompositionEnd={()=>enterGuard.current.end()}
                onKeyUp={e=>enterGuard.current.up(e.key)}
                onBlur={()=>enterGuard.current.reset()}
                onKeyDown={e=>{const action=enterGuard.current.key(e.nativeEvent);if(action==='send'||action==='block')e.preventDefault();if(action==='send')void send();}}
              />

              </div>
              <ChatDraftSend
                draft={draft}
                blocked={openingChat || (!busy && imageDraft.processing)}
                hasImages={busy || imageDraft.ids.length>0}
                className={`primary chat-send ${busy ? "is-cancel" : ""}`}
                type={busy ? "button" : "submit"}
                aria-label={busy ? "取消请求" : "发送"}
                onPointerDown={e=>{if(conversation.chatSettings?.continuousSend && document.activeElement===inputRef.current)e.preventDefault();}}
                onMouseDown={e=>{if(conversation.chatSettings?.continuousSend && document.activeElement===inputRef.current)e.preventDefault();}}
                onClick={busy ? () => {if(conversation)void stopGenerationTask(conversation.id).catch(()=>setError("停止请求失败，请稍后重试。"));} : undefined}
              >
                {busy ? <Square size={18} /> : <Send size={20} />}
              </ChatDraftSend>
              <div className="chat-compose-tools">
              <AttachmentMenu toolbar onStickerSelect={sticker=>{if(busy||pending.current||imageDraft.processing)return;keyboardAutoReply.suppressSend();void runGeneration(false,undefined,false,false,"ordinary",`[表情包:${sticker.id}:${sticker.label.replace(/[\[\]\r\n]/g," ").slice(0,100)}]`);}} disabled={busy||!imageDraft.ready} processing={imageDraft.processing} scope={imageDraft.scope} onOpenChange={setAttachmentOpen} panel={bottomPanel} onPanelChange={setBottomPanel} onChoose={(files,scope)=>void imageDraft.choose(files,draft.get(),scope)} onSyncQq={()=>void manualQqSync()} qqSyncEnabled={!!conversation&&conversation.mode==='daily'&&!conversation.worldId&&!!localStorage.getItem('claudia-qq-stable-sync-id')} qqSyncBusy={qqManualSyncBusy}/>
              {<button className="chat-reply-button" type="button" aria-label="AI 回复" title="让 AI 回复待回复消息" disabled={busy || messages.at(-1)?.role!=="user"} onClick={()=>void send(true)}><span aria-hidden="true">AI 回复</span><svg width={24} height={24} viewBox="0 0 24 24" fill="none" data-icon="double-sparkle" aria-hidden="true"><path d="M9.5 6 11.8 11.7 17.5 14 11.8 16.3 9.5 22 7.2 16.3 1.5 14 7.2 11.7Z" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round"/><path d="M19 1l1.2 3.3L23.5 5.5l-3.3 1.2L19 10l-1.2-3.3-3.3-1.2 3.3-1.2Z" fill="currentColor"/></svg></button>}
              </div>
            </form>
            <ChatExpandedPanel panel={bottomPanel} onClose={()=>setBottomPanel("none")} onStickerSelect={sticker=>{if(busy||pending.current||imageDraft.processing)return;keyboardAutoReply.suppressSend();void runGeneration(false,undefined,false,false,"ordinary",`[表情包:${sticker.id}:${sticker.label.replace(/[\[\]\r\n]/g," ").slice(0,100)}]`);}} onSyncQq={()=>void manualQqSync()} qqSyncEnabled={!!conversation&&conversation.mode==='daily'&&!conversation.worldId&&!!localStorage.getItem('claudia-qq-stable-sync-id')} qqSyncBusy={qqManualSyncBusy}/>
          </div>
          </div>
          {menuId && (
            <MessageTools
              key={`${menuId}-${previewVariant?.id || "active"}`}
              message={messages.find((m) => m.id === menuId) || null}
              conversationId={conversation.id}
              messages={messages}
              preview={previewVariant}
              selection={selection}
              expectedPath={menuPath??{timelineId:conversation.activeTimelineId,epoch:conversation.timelineEpoch??0}}
              onQuote={async(part,base)=>{
                const id=conversation.id,q=await prepareQuote(id,menuId!,part,menuPath??{timelineId:conversation.activeTimelineId,epoch:conversation.timelineEpoch??0},base);
                await refresh(id);
                if(activeConversation.current===id&&visiblePath.current?.timelineId===q.timelineId&&visiblePath.current.epoch===q.epoch)setReplyTo(q);
              }}
              onClose={() => {
                setMenuId(null);
                setPreviewVariant(undefined);
              }}
              onRefresh={() => refresh(conversation.id)}
              onError={setError}
              onGenerate={onGenerate}
              onDraft={setText}
            />
          )}
          {showSnapshots && (
            <SnapshotTools
              conversationId={conversation.id}
              onClose={() => setShowSnapshots(false)}
              onRefresh={() => refresh(conversation.id)}
            />
          )}
          {management && (
            <ChatManagement
              conversation={conversation}
              name={displayName}
              avatar={avatarSrc}
              onPreferences={async patch=>{const next=await saveChatSettings(conversation.id,patch);if(activeConversation.current===next.id)setConversation(next);}}
              onLocate={id=>{void searchableMessages(conversation.id).then(async rows=>{if(activeConversation.current!==conversation.id)return;if(!rows.some(m=>m.id===id)){setError('该消息已不在当前有效分支。');return;}jumpTo.current=id;setManagement(false);if(!messages.some(m=>m.id===id))await loadQuoteHistory(conversation.id,id);}).catch(()=>setError('无法定位消息，请稍后重试。'));}}
              worldName={
                s.worlds.find((w) => w.id === conversation.worldId)?.name
              }
              configs={configs}
              busy={busy}
              onClose={() => setManagement(false)}
              onSettings={() => s.set({ activeApp: "AI / API 设置" })}
              onSnapshots={() => {
                setManagement(false);
                setShowSnapshots(true);
              }}
              onClear={async()=>{
                const id=conversation.id;
                await clearChatHistory(id);
                if(activeConversation.current!==id)return;
                pending.current?.abort();setBusy(false);setMenuId(null);setShowSnapshots(false);setPreviewVariant(undefined);setError('');
                jumpTo.current=null;savedScroll.current=0;followBottom.current=true;
                await refresh(id);setManagement(false);setFeedback('当前会话记录已清空，好友及角色资料保留。');
              }}
              onDeleteFriend={async()=>{
                const id=conversation.id;await deleteDailyFriend(id);await s.reload();
                if(activeConversation.current===id)leaveConversation();
              }}
              onDelete={async () => {
                const id = conversation.id;
                await deleteConversation(id);
                if (activeConversation.current === id) leaveConversation();
              }}
              onApi={async (id) => {
                const next = { ...conversation, apiConfigId: id || undefined };
                await db.conversations.update(conversation.id, {
                  apiConfigId: next.apiConfigId,
                });
                if (activeConversation.current === next.id)
                  setConversation(next);
                try {
                  await resolveApi(next);
                  if (activeConversation.current === next.id) setError("");
                } catch (e) {
                  throw Error(e instanceof Error ? e.message : "API 不可用。");
                }
              }}
            />
          )}
        </>
      )}
      {error && !conversation && <p role="alert">{error}</p>}
      <KeyboardDebugPanel/>
      {conversation && <ConversationLayoutDebug/>}
    </div>
  );
}
