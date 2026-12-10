/**
 * AI 好友的回复生成器。
 *
 * 流程：读最近 N 条消息 → 调 ai-gateway（SSE）→ 逐块广播 message:delta
 *       → 结束落库 + 广播 message:new / message:done。
 *
 * 约定：同一会话同时只允许一个生成，新消息会打断旧的。
 */
import { db } from '@/lib/db'
import { broadcastToChatService } from '@/lib/chat-service'
import { recallFacts, formatMemoryBlock, rememberFromMessage } from '@/lib/memory'
import { splitByBudget, mergeSummary, formatSummary } from '@/lib/context'
import { recallHistory, formatRecallBlock } from '@/lib/recall'
import { classifyIntent } from '@/lib/intent'
import { SUMMARY_MODE, summarizeWithModel } from '@/lib/summary'
import { formatKbBlock, KB_FALLBACK, retrieveKb } from '@/lib/kb'
import { HELP_AGENT_USERNAME } from '@/lib/ai-agents'

const AI_GATEWAY_URL = process.env.AI_GATEWAY_URL ?? 'http://127.0.0.1:9200'
/** 每次读多少条消息用于「预算窗口 + 摘要」计算（不是实际进 prompt 的数量） */
const HISTORY_SCAN_LIMIT = 60
const FALLBACK_TEXT = '（走神了一下…你刚才说什么？）'

/** 「怎么用」类提问：命中则把用户引导到说明助手，不消耗模型 */
/** 陪伴型 AI 遇到产品问题时的固定引导语 */
const HANDOFF_TEXT = '这个你可以问小知哦，它专门管说明书～'
/** 自我介绍类提问：固定回答，避免检索不到就兜底 */
const SELF_INTRO = /你是谁|你是干什么|你能做什么|你负责|介绍一下你|你叫什么/
const INTRO_TEXT = '我是小知，灵犀 IM 的说明助手，专门回答加好友、建群聊、未读、朗读、记忆这些使用问题～'

/** conversationId -> 正在跑的 AbortController */
const running = new Map<string, AbortController>()

export function isAgentReplying(conversationId: string): boolean {
  return running.has(conversationId)
}

/** 中断某会话正在进行的生成（用户发新消息时调用） */
export function cancelAgentReply(conversationId: string): void {
  running.get(conversationId)?.abort()
  running.delete(conversationId)
}

/** conversationId -> 正在后台生成摘要 */
const summaryInflight = new Set<string>()
/** 防抖：溢出消息攒够几条再让模型压缩 */
const SUMMARY_MIN_PENDING = Number(process.env.SUMMARY_MIN_PENDING ?? 3)
/** 回复结束后再等一会儿，确认用户没继续说话 */
const SUMMARY_IDLE_WAIT_MS = Number(process.env.SUMMARY_IDLE_WAIT_MS ?? 3000)

interface ModelSummaryInput {
  conversationId: string
  agentId: string
  oldSummary: string
  coveredUpTo: number
  lastMsgId: number
  /** 触发本轮的用户消息 id：之后若又来了用户消息就放弃本次摘要 */
  lastHumanId: number
  lines: { role?: 'user' | 'assistant'; content: string }[]
}

/** CAS 写回：只有 summaryMsgId 还是我们看到的值时才更新，避免并发覆盖 */
async function writeSummary(input: ModelSummaryInput, text: string): Promise<number> {
  const res = await db.conversation.updateMany({
    where: {
      id: input.conversationId,
      summaryMsgId: input.coveredUpTo > 0 ? input.coveredUpTo : null,
    },
    data: { summary: text, summaryMsgId: input.lastMsgId },
  })
  return res.count
}

/**
 * 后台用模型压缩摘要：
 *  - 不阻塞本轮回复（本轮仍用旧摘要）
 *  - 等回复结束 + 用户安静后才跑，避免和推理抢端侧实例
 *  - 期间用户又说话则放弃，下次再攒
 *  - 模型失败/超时回退规则合并
 */
function scheduleModelSummary(input: ModelSummaryInput): void {
  if (input.lines.length < SUMMARY_MIN_PENDING) return
  if (summaryInflight.has(input.conversationId)) return
  summaryInflight.add(input.conversationId)

  void (async () => {
    try {
      for (let i = 0; i < 40 && isAgentReplying(input.conversationId); i++) {
        await new Promise((r) => setTimeout(r, 500))
      }
      await new Promise((r) => setTimeout(r, SUMMARY_IDLE_WAIT_MS))
      const newer = await db.message.count({
        where: {
          conversationId: input.conversationId,
          senderId: { not: input.agentId },
          id: { gt: input.lastHumanId },
        },
      })
      if (newer > 0) return

      const modelText = await summarizeWithModel(input.oldSummary, input.lines)
      const text = modelText ?? mergeSummary(input.oldSummary, input.lines)
      const saved = await writeSummary(input, text)
      if (process.env.MEMORY_DEBUG === '1') {
        console.error('[summary] %s len=%d saved=%d',
          modelText ? 'model' : 'fallback-rules', text.length, saved)
      }
    } catch (e) {
      console.error('[summary] failed:', e)
    } finally {
      summaryInflight.delete(input.conversationId)
    }
  })()
}
function sseEvents(buffer: string): { events: string[]; rest: string } {
  const events: string[] = []
  let rest = buffer
  let idx: number
  while ((idx = rest.indexOf('\n\n')) >= 0) {
    events.push(rest.slice(0, idx))
    rest = rest.slice(idx + 2)
  }
  return { events, rest }
}

function payloadFromEvent(chunk: string): Record<string, unknown> | null {
  const line = chunk.split('\n').find((l) => l.startsWith('data:'))
  if (!line) return null
  try {
    return JSON.parse(line.slice(5).trim())
  } catch {
    return null
  }
}

export async function respondAsAgent(conversationId: string, agentId: string): Promise<void> {
  cancelAgentReply(conversationId)
  const controller = new AbortController()
  running.set(conversationId, controller)

  const room = `conv:${conversationId}`
  let agent: { id: string; username: string; nickname: string; avatarColor: string; persona: string } | null = null

  try {
    const found = await db.user.findUnique({
      where: { id: agentId },
      select: { id: true, username: true, nickname: true, avatarColor: true, persona: true, kind: true },
    })
    if (!found || found.kind !== 'ai') return
    agent = found

    // 取比预算窗口更多的消息：多出来的部分用于生成滚动摘要
    const history = await db.message.findMany({
      where: { conversationId },
      orderBy: { id: 'desc' },
      take: HISTORY_SCAN_LIMIT,
      select: { id: true, senderId: true, content: true },
    })
    const ordered = history.slice().reverse()
    if (ordered.length === 0) return

    const withRole = ordered.map((m) => ({
      ...m,
      role: (m.senderId === agentId ? 'assistant' : 'user') as 'user' | 'assistant',
    }))

    // 按 token 预算切分：recent 进 prompt，overflow 进摘要
    const { recent, overflow } = splitByBudget(withRole)

    // 最近一条「人类」消息：记忆按人隔离，只取这个人说过的话
    const lastHuman = [...ordered].reverse().find((m) => m.senderId !== agentId)

    // 滚动摘要：只处理上次摘要之后的新溢出消息，避免重复压缩
    const conv = await db.conversation.findUnique({
      where: { id: conversationId },
      select: { summary: true, summaryMsgId: true },
    })
    let summary = conv?.summary ?? ''
    const coveredUpTo = conv?.summaryMsgId ?? 0
    const toSummarize = overflow.filter((m) => m.id > coveredUpTo)
    if (toSummarize.length) {
      if (SUMMARY_MODE === 'model') {
        // 异步：本轮先用旧摘要，后台压缩完成后再生效（CAS 写回，失败回退规则）
        scheduleModelSummary({
          conversationId,
          agentId,
          oldSummary: summary,
          coveredUpTo,
          lastMsgId: toSummarize[toSummarize.length - 1].id,
          lastHumanId: lastHuman?.id ?? 0,
          lines: toSummarize.map((m) => ({ role: m.role, content: m.content })),
        })
      } else {
        summary = mergeSummary(summary, toSummarize)
        await db.conversation.update({
          where: { id: conversationId },
          data: { summary, summaryMsgId: toSummarize[toSummarize.length - 1].id },
        })
      }
    }

    const messages = recent.map((m) => ({ role: m.role, content: m.content }))

    if (process.env.MEMORY_DEBUG === '1') {
      console.error(
        '[ai-agent] ctx recent=%d overflow=%d toSum=%d summaryLen=%d',
        recent.length,
        overflow.length,
        toSummarize.length,
        summary.length
      )
    }

    const isHelper = agent.username === HELP_AGENT_USERNAME
    const askText = lastHuman?.content ?? ''
    const parts: string[] = [agent.persona]
    const summaryBlock = formatSummary(summary)
    if (summaryBlock) parts.push(summaryBlock)

    // 说明助手：命中知识库就注入；未命中直接兜底（不调模型，避免编造）
    // 陪伴型 AI：遇到「怎么用」类提问，固定引导去找小知
    let canned: string | null = null
    // 陪伴型 AI 的意图：模型分类（失败自动回退规则，见 intent.ts）
    let intentLabel: 'howto' | 'recall' | 'chat' = 'chat'
    if (isHelper) {
      if (SELF_INTRO.test(askText)) {
        canned = INTRO_TEXT
      } else {
        try {
          const hits = await retrieveKb(askText)
          const kbBlock = formatKbBlock(hits)
          if (kbBlock) parts.push(kbBlock)
          else canned = KB_FALLBACK
        } catch (e) {
          console.error('[ai-agent] 知识库检索失败:', e)
          canned = KB_FALLBACK
        }
      }
    } else {
      const intent = await classifyIntent(askText)
      intentLabel = intent.label
      if (process.env.MEMORY_DEBUG === '1') {
        console.error('[ai-agent] intent=%s (%s) text=%s', intent.label, intent.source, askText.slice(0, 20))
      }
      if (intent.label === 'howto') canned = HANDOFF_TEXT
    }

    if (lastHuman && !isHelper) {
      try {
        const facts = await recallFacts(lastHuman.senderId, lastHuman.content, 3)
        if (process.env.MEMORY_DEBUG === '1') {
          console.error('[ai-agent] memory=%d %s', facts.length, facts.map((f) => f.content).join(' | '))
        }
        const block = formatMemoryBlock(facts)
        if (block) parts.push(block)
      } catch (e) {
        console.error('[ai-agent] 记忆召回失败:', e)
      }

      // 情景记忆：把被挤出上下文的历史原文捞回来（回忆意图由分类器判定）
      if (intentLabel === 'recall') {
        try {
          const recalled = await recallHistory(
            conversationId,
            lastHuman.content,
            recent.map((m) => m.id),
            2
          )
          const block = formatRecallBlock(recalled)
          if (block) parts.push(block)
          if (process.env.MEMORY_DEBUG === '1') {
            console.error('[ai-agent] recall=%d', recalled.length)
          }
        } catch (e) {
          console.error('[ai-agent] 历史检索失败:', e)
        }
      }
    }
    const persona = parts.filter(Boolean).join('\n\n')

    // 「正在输入」
    await broadcastToChatService({
      room,
      event: 'typing:update',
      payload: {
        conversationId,
        userId: agent.id,
        nickname: agent.nickname,
        isTyping: true,
      },
    })

    if (process.env.MEMORY_DEBUG === '1') {
      console.error('[ai-agent] persona=%s', JSON.stringify(persona))
    }

    let text = ''

    if (canned) {
      // 固定话术（知识库未命中 / 陪伴型 AI 引导去找小知）：不调模型，直接推送
      text = canned
      await broadcastToChatService({
        room,
        event: 'message:delta',
        payload: {
          conversationId,
          agentId: agent.id,
          nickname: agent.nickname,
          avatarColor: agent.avatarColor,
          text: canned,
        },
      })
    } else {
      const res = await fetch(`${AI_GATEWAY_URL}/v1/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages,
          persona,
          session_id: conversationId,
          // 说明助手要准确：低温度、短回答；陪伴型保持默认
          temperature: isHelper ? 0.3 : 0.7,
          ...(isHelper ? { max_tokens: 120 } : {}),
        }),
        signal: controller.signal,
      })
      if (!res.ok || !res.body) throw new Error(`ai-gateway ${res.status}`)

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      // 增量合批：逐 token 广播太碎（一条回复几十次），每 80ms 合一次
      const agentId = agent.id
      const agentNickname = agent.nickname
      const agentColor = agent.avatarColor
      let pending = ''
      let lastFlush = 0
      const flush = async () => {
        if (!pending) return
        const piece = pending
        pending = ''
        await broadcastToChatService({
          room,
          event: 'message:delta',
          payload: {
            conversationId,
            agentId,
            nickname: agentNickname,
            avatarColor: agentColor,
            text: piece,
          },
        })
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const parsed = sseEvents(buf)
        buf = parsed.rest
        for (const chunk of parsed.events) {
          const evt = payloadFromEvent(chunk)
          if (!evt) continue
          if (evt.type === 'delta' && typeof evt.text === 'string' && evt.text) {
            text += evt.text
            pending += evt.text
            if (Date.now() - lastFlush >= 80) {
              lastFlush = Date.now()
              await flush()
            }
          } else if (evt.type === 'error') {
            throw new Error(String(evt.message ?? 'ai-gateway error'))
          }
        }
      }
      await flush()
    }

    const content = text.trim() || FALLBACK_TEXT
    const saved = await db.message.create({
      data: { conversationId, senderId: agent.id, content },
      include: { sender: true },
    })
    await db.conversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    })

    // 异步抽取长期记忆（不阻塞回复，失败不影响对话）
    if (lastHuman) {
      void rememberFromMessage(lastHuman.senderId, lastHuman.content, lastHuman.id).catch((e) =>
        console.error('[ai-agent] 记忆抽取失败:', e)
      )
    }

    await broadcastToChatService({
      room,
      event: 'message:new',
      payload: {
        message: {
          id: saved.id,
          conversationId: saved.conversationId,
          senderId: saved.senderId,
          senderNickname: saved.sender.nickname,
          senderAvatarColor: saved.sender.avatarColor,
          senderKind: saved.sender.kind,
          content: saved.content,
          createdAt: saved.createdAt.toISOString(),
        },
      },
    })
  } catch (e) {
    if ((e as Error).name !== 'AbortError') {
      console.error('[ai-agent] 生成失败:', e)
      // 失败降级：让用户知道不是没反应
      try {
        if (agent) {
          await broadcastToChatService({
            room,
            event: 'message:delta',
            payload: {
              conversationId,
              agentId: agent.id,
              nickname: agent.nickname,
              avatarColor: agent.avatarColor,
              text: FALLBACK_TEXT,
            },
          })
        }
      } catch {
        /* ignore */
      }
    }
  } finally {
    running.delete(conversationId)
    // 清掉 typing
    if (agent) {
      await broadcastToChatService({
        room,
        event: 'typing:update',
        payload: { conversationId, userId: agent.id, nickname: agent.nickname, isTyping: false },
      }).catch(() => {})
    }
    await broadcastToChatService({
      room,
      event: 'message:done',
      payload: { conversationId, agentId },
    }).catch(() => {})
  }
}
