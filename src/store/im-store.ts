'use client'

import { create } from 'zustand'
import type {
  SessionUser,
  ConversationSummary,
  ChatMessage,
  FriendInfo,
  FriendRequest,
  TypingUser,
} from '@/lib/im-types'

interface IMState {
  // 认证
  me: SessionUser | null
  authChecked: boolean
  token: string | null

  // 数据
  conversations: ConversationSummary[]
  activeConversationId: string | null
  messages: Record<string, ChatMessage[]>
  hasMore: Record<string, boolean>
  loadingMessages: Record<string, boolean>
  friends: FriendInfo[]
  friendRequests: FriendRequest[]

  // 实时状态
  connected: boolean
  onlineUserIds: Set<string>
  typing: Record<string, TypingUser[]> // conversationId -> typing users
  /** AI 好友正在流式输出：conversationId -> 当前累积文本 */
  streaming: Record<string, { agentId: string; nickname: string; avatarColor: string; text: string }>
  sending: boolean

  // 操作
  setMe: (me: SessionUser | null) => void
  setAuthChecked: (v: boolean) => void
  setToken: (t: string | null) => void
  setConnected: (v: boolean) => void
  setConversations: (convs: ConversationSummary[]) => void
  upsertConversation: (conv: ConversationSummary) => void
  setActiveConversation: (id: string | null) => void
  setMessages: (conversationId: string, messages: ChatMessage[], hasMore: boolean) => void
  prependMessages: (conversationId: string, messages: ChatMessage[], hasMore: boolean) => void
  appendMessage: (message: ChatMessage) => void
  /** 乐观插入一条待发送消息（clientMsgId 用于失败重试与去重） */
  addOptimisticMessage: (message: ChatMessage) => void
  /** 更新某条待发送消息的状态（sending / failed / undefined=已确认） */
  setMessageStatus: (
    conversationId: string,
    clientMsgId: string,
    status: "sending" | "failed" | undefined
  ) => void
  setLoadingMessages: (conversationId: string, v: boolean) => void
  setFriends: (friends: FriendInfo[]) => void
  setFriendRequests: (requests: FriendRequest[]) => void
  removeFriendRequest: (id: string) => void
  setOnlineUserIds: (ids: string[]) => void
  setUserOnline: (userId: string, online: boolean) => void
  setTyping: (conversationId: string, userId: string, nickname: string, isTyping: boolean) => void
  appendStreaming: (
    conversationId: string,
    agent: { id: string; nickname: string; avatarColor: string },
    text: string
  ) => void
  clearStreaming: (conversationId: string) => void
  setSending: (v: boolean) => void
  clearUnread: (conversationId: string) => void
  reset: () => void
}

export const useIMStore = create<IMState>((set) => ({
  me: null,
  authChecked: false,
  token: null,

  conversations: [],
  activeConversationId: null,
  messages: {},
  hasMore: {},
  loadingMessages: {},
  friends: [],
  friendRequests: [],

  connected: false,
  onlineUserIds: new Set<string>(),
  typing: {},
  streaming: {},
  sending: false,

  setMe: (me) => set({ me }),
  setAuthChecked: (v) => set({ authChecked: v }),
  setToken: (t) => set({ token: t }),
  setConnected: (v) => set({ connected: v }),
  setConversations: (conversations) => set({ conversations }),
  upsertConversation: (conv) =>
    set((state) => {
      const others = state.conversations.filter((c) => c.id !== conv.id)
      return { conversations: [conv, ...others] }
    }),
  setActiveConversation: (id) => set({ activeConversationId: id }),
  setMessages: (conversationId, messages, hasMore) =>
    set((state) => ({
      messages: { ...state.messages, [conversationId]: messages },
      hasMore: { ...state.hasMore, [conversationId]: hasMore },
    })),
  prependMessages: (conversationId, older, hasMore) =>
    set((state) => {
      const existing = state.messages[conversationId] ?? []
      const existingIds = new Set(existing.map((m) => m.id))
      const deduped = older.filter((m) => !existingIds.has(m.id))
      return {
        messages: { ...state.messages, [conversationId]: [...deduped, ...existing] },
        hasMore: { ...state.hasMore, [conversationId]: hasMore },
      }
    }),
  appendMessage: (message) =>
    set((state) => {
      const list = state.messages[message.conversationId]
      // 消息列表未加载（用户没打开过该会话）则跳过，等打开时拉取
      if (!list) return state
      // 同一个 clientMsgId 的乐观消息 → 用服务端版本替换（发送方从 socket/HTTP 收到自己消息时走这里）
      if (message.clientMsgId) {
        const idx = list.findIndex((m) => m.clientMsgId && m.clientMsgId === message.clientMsgId)
        if (idx >= 0) {
          const next = list.slice()
          next[idx] = { ...message, status: undefined }
          return { messages: { ...state.messages, [message.conversationId]: next } }
        }
      }
      if (list.some((m) => m.id === message.id)) return state
      return {
        messages: { ...state.messages, [message.conversationId]: [...list, message] },
      }
    }),
  addOptimisticMessage: (message) =>
    set((state) => {
      const list = state.messages[message.conversationId]
      if (!list) return state
      return {
        messages: { ...state.messages, [message.conversationId]: [...list, message] },
      }
    }),
  setMessageStatus: (conversationId, clientMsgId, status) =>
    set((state) => {
      const list = state.messages[conversationId]
      if (!list) return state
      return {
        messages: {
          ...state.messages,
          [conversationId]: list.map((m) =>
            m.clientMsgId === clientMsgId ? { ...m, status } : m
          ),
        },
      }
    }),
  setLoadingMessages: (conversationId, v) =>
    set((state) => ({ loadingMessages: { ...state.loadingMessages, [conversationId]: v } })),
  setFriends: (friends) => set({ friends }),
  setFriendRequests: (requests) => set({ friendRequests: requests }),
  removeFriendRequest: (id) =>
    set((state) => ({ friendRequests: state.friendRequests.filter((r) => r.id !== id) })),
  setOnlineUserIds: (ids) => set({ onlineUserIds: new Set(ids) }),
  setUserOnline: (userId, online) =>
    set((state) => {
      const next = new Set(state.onlineUserIds)
      if (online) next.add(userId)
      else next.delete(userId)
      return { onlineUserIds: next }
    }),
  setTyping: (conversationId, userId, nickname, isTyping) =>
    set((state) => {
      const list = state.typing[conversationId] ?? []
      let next: TypingUser[]
      if (isTyping) {
        next = list.some((t) => t.userId === userId)
          ? list.map((t) => (t.userId === userId ? { ...t, at: Date.now() } : t))
          : [...list, { userId, nickname, at: Date.now() }]
      } else {
        next = list.filter((t) => t.userId !== userId)
      }
      return { typing: { ...state.typing, [conversationId]: next } }
    }),
  setSending: (v) => set({ sending: v }),
  appendStreaming: (conversationId, agent, text) =>
    set((state) => {
      const prev = state.streaming[conversationId]
      return {
        streaming: {
          ...state.streaming,
          [conversationId]: {
            agentId: agent.id,
            nickname: agent.nickname,
            avatarColor: agent.avatarColor,
            text: (prev?.agentId === agent.id ? prev.text : '') + text,
          },
        },
      }
    }),
  clearStreaming: (conversationId) =>
    set((state) => {
      const next = { ...state.streaming }
      delete next[conversationId]
      return { streaming: next }
    }),
  clearUnread: (conversationId) =>
    set((state) => ({
      conversations: state.conversations.map((c) =>
        c.id === conversationId ? { ...c, unreadCount: 0 } : c
      ),
    })),
  reset: () =>
    set({
      me: null,
      token: null,
      conversations: [],
      activeConversationId: null,
      messages: {},
      hasMore: {},
      loadingMessages: {},
      friends: [],
      friendRequests: [],
      connected: false,
      onlineUserIds: new Set<string>(),
      typing: {},
      streaming: {},
      sending: false,
    }),
}))
