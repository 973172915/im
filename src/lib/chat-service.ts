import { io, Socket } from 'socket.io-client'

const CHAT_SERVICE_URL = 'http://localhost:3003'
const INTERNAL_SECRET = 'im-internal-secret'

export interface BroadcastPayload {
  room?: string
  userIds?: string[]
  event: string
  payload: unknown
}

const globalForChat = globalThis as unknown as {
  internalChatSocket: Socket | undefined
}

/**
 * 熔断：chat-service 不可用时直接丢弃广播，不阻塞推理链路。
 *
 * 背景：实时推送是"锦上添花"，不能让它拖垮回复。
 * 之前的实现每次广播最坏等 1.5s(连接) + 2s(ack) + 4s(重连) + 2s(ack) ≈ 9.5s，
 * 而一条回复要广播几十次（逐 token），chat-service 一挂回复就从 6s 变成 60s。
 */
const BREAKER_BASE_MS = Number(process.env.CHAT_BRIDGE_BREAKER_MS ?? 5000)
const CONNECT_WAIT_MS = Number(process.env.CHAT_BRIDGE_CONNECT_MS ?? 250)
const ACK_TIMEOUT_MS = Number(process.env.CHAT_BRIDGE_ACK_MS ?? 500)

let failures = 0
let degradedUntil = 0

function isDegraded(): boolean {
  return Date.now() < degradedUntil
}

function markFailure(): void {
  failures += 1
  // 指数退避，最长 30s 后再试
  const backoff = Math.min(30000, BREAKER_BASE_MS * Math.pow(2, Math.min(failures - 1, 3)))
  degradedUntil = Date.now() + backoff
  if (failures === 1) {
    console.warn('[chat-service] bridge unavailable, pausing broadcasts for %dms', backoff)
  }
}

function markSuccess(): void {
  if (failures > 0) console.log('[chat-service] bridge recovered')
  failures = 0
  degradedUntil = 0
}

function getInternalSocket(): Socket {
  if (!globalForChat.internalChatSocket) {
    const sock = io(CHAT_SERVICE_URL, {
      path: '/',
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionAttempts: Infinity,
      auth: { internal: true, secret: INTERNAL_SECRET },
    })
    sock.on('connect', () => console.log('[chat-service] internal bridge connected'))
    sock.on('disconnect', () => console.log('[chat-service] internal bridge disconnected'))
    sock.on('connect_error', (err) => console.error('[chat-service] bridge connect error:', err.message))
    globalForChat.internalChatSocket = sock
  }
  return globalForChat.internalChatSocket
}

function destroyInternalSocket() {
  const sock = globalForChat.internalChatSocket
  if (sock) {
    sock.removeAllListeners()
    sock.disconnect()
    globalForChat.internalChatSocket = undefined
  }
}

function waitForConnect(sock: Socket, timeoutMs = CONNECT_WAIT_MS): Promise<void> {
  if (sock.connected) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      sock.off('connect', onConnect)
      resolve()
    }, timeoutMs)
    const onConnect = () => {
      clearTimeout(timer)
      resolve()
    }
    sock.once('connect', onConnect)
  })
}

/** 带 ack 的 emit；超时即视为失败（不再无限等） */
function emitWithAck(sock: Socket, event: string, payload: unknown, timeoutMs = ACK_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      sock.timeout(timeoutMs).emit(event, payload, (err: unknown) => {
        resolve(!err)
      })
    } catch {
      resolve(false)
    }
  })
}

/**
 * 尝试一次广播：熔断中直接返回；未连接只等很短时间；失败后异步重建桥接。
 * 返回是否成功（调用方一般不需要关心）。
 */
async function tryBroadcast(event: string, payload: unknown): Promise<boolean> {
  if (isDegraded()) return false

  const sock = getInternalSocket()
  if (!sock.connected) {
    await waitForConnect(sock, CONNECT_WAIT_MS)
  }
  if (!sock.connected) {
    markFailure()
    // 异步重建，不阻塞调用方
    void Promise.resolve().then(() => {
      if (!sock.connected) destroyInternalSocket()
    })
    return false
  }

  if (await emitWithAck(sock, event, payload)) {
    markSuccess()
    return true
  }

  markFailure()
  void Promise.resolve().then(() => destroyInternalSocket())
  return false
}

/** 通过 chat-service 广播事件；失败静默丢弃（实时推送不阻塞业务） */
export async function broadcastToChatService(payload: BroadcastPayload): Promise<void> {
  try {
    await tryBroadcast('internal:broadcast', payload)
  } catch (e) {
    console.error('[chat-service] broadcast failed:', e)
  }
}

/** 通知在线用户重新同步其会话房间（新会话/新成员加入后调用） */
export async function refreshChatRooms(userIds: string[]): Promise<void> {
  if (userIds.length === 0) return
  try {
    await tryBroadcast('internal:refresh-rooms', { userIds })
  } catch (e) {
    console.error('[chat-service] refresh-rooms failed:', e)
  }
}
