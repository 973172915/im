/**
 * 产品知识库检索（RAG 的 R）。
 *
 * 数据来源：`docs/kb/im-manual.md` 按 `##` 切节、节内切句，导入为
 * `MemoryItem { scope: 'global', kind: 'doc', embedding }`。
 *
 * 设计取舍：
 *  1. 与用户事实记忆共用一张表但用 scope/kind 隔离，避免污染 /api/memory 的列表
 *  2. **主题词门控 + 向量排序**：封闭域手册里，单靠余弦分不开「能视频通话吗」（实测 0.599）
 *     和真实问题（0.51–0.76），所以先用产品词筛一遍，再用向量挑最相关的句子
 *  3. 检索不到就返回空 —— 由调用方给固定兜底话术，不让模型自由发挥
 */
import { db } from '@/lib/db'
import { bytesToVec, cosine, embedOne } from '@/lib/embed'

export interface KbHit {
  id: string
  content: string
  score: number
}

/** 向量阈值（句级块实测：命中 0.51–0.76） */
const MIN_SCORE = Number(process.env.KB_MIN_SCORE ?? 0.48)
const TOP_K = Number(process.env.KB_TOP_K ?? 2)

/**
 * 主题词门控：只回答本产品功能相关的问题。
 * 「能视频通话吗」「能换皮肤吗」不含这些词，直接走兜底，不交给模型猜。
 */
const TOPIC_WORDS = [
  '好友', '群聊', '建群', '邀请', '成员', '消息', '未读', '已读', '红点',
  '朗读', '语音', '声音', '记忆', '忘记', '密码', '注册', '登录', '昵称',
  '在线', '离线', '重试', '失败', '历史', '小知', '沐雪', '手册', '这个软件', '这个应用',
]

export function isProductQuestion(query: string): boolean {
  return TOPIC_WORDS.some((w) => query.includes(w))
}

/** 检索不到时的固定回复：明确列出可问范围，避免编造功能 */
export const KB_FALLBACK =
  '这个我还不太确定呢～你可以问我：加好友、建群聊、未读消息、语音朗读、记忆、为什么显示离线。'

export async function kbSize(): Promise<number> {
  return db.memoryItem.count({ where: { scope: 'global', kind: 'doc' } })
}

export async function retrieveKb(query: string): Promise<KbHit[]> {
  const q = (query ?? '').trim()
  if (!q || !isProductQuestion(q)) return []

  const rows = await db.memoryItem.findMany({
    where: { scope: 'global', kind: 'doc', embedding: { not: null } },
    select: { id: true, content: true, embedding: true },
  })
  if (!rows.length) return []

  const qv = await embedOne(q)
  if (!qv) return []

  const scored: KbHit[] = []
  for (const r of rows) {
    if (!r.embedding) continue
    const score = cosine(qv, bytesToVec(new Uint8Array(r.embedding)))
    if (score >= MIN_SCORE) scored.push({ id: r.id, content: r.content, score })
  }
  scored.sort((a, b) => b.score - a.score)
  const hits = scored.slice(0, TOP_K)

  if (hits.length) {
    // 命中计数（不阻塞回复）
    void db.memoryItem
      .updateMany({
        where: { id: { in: hits.map((h) => h.id) } },
        data: { lastUsedAt: new Date(), usedCount: { increment: 1 } },
      })
      .catch(() => {})
  }
  return hits
}

/** 拼成注入 system prompt 的知识块 */
export function formatKbBlock(hits: KbHit[]): string {
  if (!hits.length) return ''
  return [
    '以下是《使用手册》中与该问题最相关的段落：',
    ...hits.map((h) => `- ${h.content}`),
    '回答要求：只依据以上内容，用 1-3 句话给出做法；段落里出现「只能」「需要」「没有…入口」时，要把替代做法说出来，不要笼统回答「没有这个功能」。',
    '只有当手册确实没提到该功能时，才回答「这个功能还没有哦」。',
  ].join('\n')
}
