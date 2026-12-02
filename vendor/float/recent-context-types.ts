export type NativeTimelineEntry = {
    id: string;
    sourceApp: "chat" | "moments" | "story" | "vn" | "map" | "game" | "diary" | "xiaohongshu" | "interview_magazine" | "cocreate" | "checkphone" | "custom_app";
    sourceDetail?: "direct" | "group" | "system" | "story" | "chat_offline" | "game" | "diary_entry" | "notewall" | "xiaohongshu" | "black_market_theater" | "interview_issue" | "interview_shared_issue" | "cocreate_project" | "checkphone" | "custom_app_event"; // chat sub-type: 1:1 vs group chat vs system note
    authorType?: "user" | "character" | "npc"; // who authored this entry
    postAuthorType?: "user" | "character"; // for moments: who owns the parent post
    sessionId?: string;
    groupSessionId?: string; // for group chat: which group session
    groupName?: string;      // for group chat: display name of the group
    timestamp: string; // ISO date
    content: string;   // formatted content for display / summarization
    momentsMeta?: NativeMomentMeta;
    customAppId?: string;
    customAppName?: string;
    customAppLabel?: string;
};

export type NativeMomentComment = {
    id: string;
    author: string;
    content: string;
    createdAt: string;
    time: string;
    replyToCommentId?: string;
    replyToAuthorName?: string;
};

export type NativeMomentMeta = {
    author: string;
    content: string;
    location?: string;
    photoUrl?: string;
    photoDescription?: string;
    comments: NativeMomentComment[];
};

/** A single feature's recent data block for prompt injection. */
export type RecentBlock = {
    tag: string;     // XML tag name, e.g. "recent_chat"
    content: string; // formatted text (empty string = this block wraps the actual history)
};

export type UnifiedRecentItem =
    | {
        kind: "event";
        timestamp: string;
        sourceApp: NativeTimelineEntry["sourceApp"];
        sourceTag: string;
        text: string;
    }
    | {
        kind: "history";
        timestamp: string;
        historyIndex: number;
    };
