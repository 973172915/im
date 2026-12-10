/**
 * 长期记忆：抽取 / 存储 / 召回 / 注入。
 *
 * 设计要点：
 *  1. 抽取用规则（确定性、零延迟、离线可用），后续可替换成小模型抽取
 *  2. 存储按 userId 隔离，scope=global 预留给知识库
 *  3. 召回是「关键词命中 + 时间新鲜度」，向量层留作第二阶段
 *  4. 注入有字数上限，避免破坏微调后的短句人设
 */
import { db } from '@/lib/db'
import { embedOne, cosine, vecToBytes, bytesToVec } from '@/lib/embed'
import { EXTRACT_MODE, FACT_TYPES, extractFactsWithModel } from '@/lib/extract-model'

/** 一条可抽取的事实模板 */
interface Rule {
  id: string
  /** 匹配用户消息 */
  re: RegExp
  /** 由匹配结果生成事实文本 */
  fact: (m: RegExpMatchArray) => string
  /** 召回用的关键词（命中任意一个即可加分） */
  keywords: string[]
  /** 有效期（天）；null 表示长期有效 */
  ttlDays: number | null
  /** 置信度 */
  confidence: number
}

const RULES: Rule[] = [
  {
    id: 'overtime',
    re: /(加班|熬夜|通宵)/,
    fact: () => '最近经常加班或熬夜，比较累',
    keywords: ['加班', '熬夜', '通宵', '累', '工作', '上班'],
    ttlDays: 14,
    confidence: 0.9,
  },
  {
    id: 'tired',
    re: /(好累|很累|累死|压力(?:好)?大|扛不住|顶不住|好烦|烦死)/,
    fact: () => '最近压力偏大，容易觉得累',
    keywords: ['累', '压力', '烦', '困', '没精神'],
    ttlDays: 14,
    confidence: 0.8,
  },
  {
    id: 'sleep',
    re: /(失眠|睡不着|睡不好|起不来|熬夜到)/,
    fact: () => '最近睡眠不太好',
    keywords: ['失眠', '睡不着', '睡不好', '困', '熬夜'],
    ttlDays: 21,
    confidence: 0.85,
  },
  {
    id: 'job',
    re: /我是(?:一?名?)?(程序员|工程师|设计师|产品经理|运营|老师|学生|医生|护士|销售|律师)/,
    fact: (m) => `职业是${m[1]}`,
    keywords: ['工作', '职业', '上班', '公司', '行业', '哪行', '干什么'],
    ttlDays: null,
    confidence: 0.9,
  },
  {
    id: 'company',
    re: /我在(.{2,10}?)(?:工作|上班)/,
    fact: (m) => `在${m[1]}工作`,
    keywords: ['工作', '公司', '上班', '单位'],
    ttlDays: null,
    confidence: 0.8,
  },
  {
    id: 'name',
    re: /(?:我叫|我的名字是|叫我)([\u4e00-\u9fa5]{2,4})(?:[，。！？,.!?\s]|$)/,
    fact: (m) => `名字叫${m[1]}`,
    keywords: ['名字', '叫我', '称呼'],
    ttlDays: null,
    confidence: 0.9,
  },
  {
    id: 'dislike',
    re: /我(?:不喜欢|讨厌|受不了)(.{2,10}?)(?:[，。！？,.!?\s]|$)/,
    fact: (m) => `不喜欢${m[1]}`,
    keywords: ['不喜欢', '讨厌', '受不了'],
    ttlDays: null,
    confidence: 0.8,
  },
  {
    id: 'like',
    re: /我(?:很)?(?:喜欢|爱)(.{2,10}?)(?:[，。！？,.!?\s]|$)/,
    fact: (m) => `喜欢${m[1]}`,
    keywords: ['喜欢', '爱'],
    ttlDays: null,
    confidence: 0.75,
  },
  {
    id: 'pet',
    re: /我(?:养了?|家有)(.{1,4}?)(猫|狗|仓鼠|兔子|鸟)/,
    fact: (m) => `养了${m[1]}${m[2]}`,
    keywords: ['猫', '狗', '宠物', '养'],
    ttlDays: null,
    confidence: 0.85,
  },
  {
    id: 'petname',
    re: /我(?:的|家)?(猫|狗|仓鼠|兔子|鸟)(?:的名字)?(?:叫|名叫)([\u4e00-\u9fa5]{1,4})/,
    fact: (m) => `${m[1]}的名字叫${m[2]}`,
    keywords: ['猫', '狗', '宠物', '名字', '叫'],
    ttlDays: null,
    confidence: 0.85,
  },
  {
    id: 'address',
    re: /我(?:现在)?住在([\u4e00-\u9fa5]{2,6})/,
    fact: (m) => `住在${m[1]}`,
    keywords: ['住', '城市', '哪里', '地方', '家'],
    ttlDays: null,
    confidence: 0.85,
  },
  {
    id: 'appointment',
    re: /(?:约了?|约好|约定)([^，。！？,.!?\s]{2,12})/,
    fact: (m) => `约了${m[1]}`,
    keywords: ['约', '安排', '见面', '吃饭', '计划'],
    ttlDays: 30,
    confidence: 0.8,
  },
  {
    id: 'interview',
    re: /((?:下|这)?(?:周|星期)[一二三四五六日天]|明天|后天)(?:要|去)?(?:有|有个)?面试/,
    fact: (m) => `${m[1]}有面试`,
    keywords: ['面试', '工作', '求职', '下周'],
    ttlDays: 30,
    confidence: 0.85,
  },
]

export interface ExtractedFact {
  ruleId: string
  /** 事实类型：规则版的 ruleId 或模型给的 type，用于同类型语义去重 */
  type: string
  content: string
  keywords: string[]
  confidence: number
  ttlDays: number | null
}

/** 从一条用户消息里抽取事实（纯函数，便于测试） */
export function extractFacts(text: string): ExtractedFact[] {
  const input = (text || '').trim()
  if (!input || input.length > 200) return []

  const out: ExtractedFact[] = []
  const seen = new Set<string>()

  for (const rule of RULES) {
    const m = input.match(rule.re)
    if (!m) continue
    const content = rule.fact(m)
    if (seen.has(content)) continue
    seen.add(content)
    out.push({
      ruleId: rule.id,
      type: rule.id,
      content,
      keywords: rule.keywords,
      confidence: rule.confidence,
      ttlDays: rule.ttlDays,
    })
  }
  return out
}

/** 语义相近的类型归组：模型对同一件事可能给 company 或 job，需要放在一组里比 */
const TYPE_GROUP: Record<string, string> = {
  company: 'employment',
  job: 'employment',
  pet: 'pet',
  petname: 'pet',
}

function sameGroupTypes(type: string): string[] {
  const g = TYPE_GROUP[type] ?? type
  const all = Array.from(new Set([type, ...FACT_TYPES]))
  return all.filter((t) => (TYPE_GROUP[t] ?? t) === g)
}

/** 同内容去重：更新置信度与时间，不新增行 */
export async function saveFacts(
  userId: string,
  facts: ExtractedFact[],
  sourceMsgId?: number
): Promise<number> {
  if (!facts.length) return 0

  /** 语义去重阈值：模型抽取的措辞会飘（"在字节上班"/"在字节工作"），靠余弦合并 */
  const dedupCos = Number(process.env.FACT_DEDUP_COS ?? 0.82)

  let saved = 0
  for (const f of facts) {
    const existing = await db.memoryItem.findFirst({
      where: { userId, kind: 'fact', content: f.content },
      select: { id: true },
    })

    const expiresAt = f.ttlDays ? new Date(Date.now() + f.ttlDays * 86400_000) : null
    const vec = await embedOne(f.content)

    if (existing) {
      await db.memoryItem.update({
        where: { id: existing.id },
        data: {
          type: f.type,
          confidence: f.confidence,
          expiresAt,
          keywords: f.keywords.join(' '),
          ...(vec ? { embedding: vecToBytes(vec) } : {}),
        },
      })
      continue
    }

    // 语义去重：和已有事实太像就合并，避免模型换个说法就存一条新的
    let dupId: string | null = null
    if (vec && dedupCos > 0 && dedupCos <= 1) {
      const cands = await db.memoryItem.findMany({
        where: { userId, kind: 'fact', type: { in: sameGroupTypes(f.type) }, embedding: { not: null } },
        select: { id: true, embedding: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      })
      let best = 0
      for (const c of cands) {
        if (!c.embedding) continue
        const cos = cosine(vec, bytesToVec(c.embedding as Uint8Array))
        if (cos > best) {
          best = cos
          dupId = c.id
        }
      }
      if (best < dedupCos) dupId = null
    }

    if (dupId) {
      await db.memoryItem
        .update({
          where: { id: dupId },
          data: {
            confidence: f.confidence,
            expiresAt,
            keywords: f.keywords.join(' '),
            ...(vec ? { embedding: vecToBytes(vec) } : {}),
          },
        })
        .catch(() => {})
      continue
    }

    await db.memoryItem.create({
      data: {
        scope: 'user',
        userId,
        kind: 'fact',
        type: f.type,
        content: f.content,
        keywords: f.keywords.join(' '),
        confidence: f.confidence,
        sourceMsgId,
        expiresAt,
        ...(vec ? { embedding: vecToBytes(vec) } : {}),
      },
    })
    saved++
  }
  return saved
}

/** 从一条消息中抽取并保存（给 ai-agent 异步调用） */
export async function rememberFromMessage(
  userId: string,
  text: string,
  sourceMsgId?: number
): Promise<number> {
  let facts: ExtractedFact[]

  if (EXTRACT_MODE === 'model') {
    const drafts = await extractFactsWithModel(text)
    if (drafts) {
      // 模型输出合法（含空数组）→ 用模型结果
      facts = drafts.map((d) => ({
        ruleId: 'model',
        type: d.type,
        content: d.content,
        keywords: d.keywords,
        confidence: d.confidence,
        ttlDays: d.ttlDays,
      }))
    } else {
      // 解析失败/超时 → 回退规则，保证不丢
      facts = extractFacts(text)
    }
  } else {
    facts = extractFacts(text)
  }

  return saveFacts(userId, facts, sourceMsgId)
}

export interface RecalledFact {
  id: string
  content: string
  score: number
}

/** 显式回忆意图：「你还记得吗」「上次」「之前」——此时按时间取最近的记忆，不依赖关键词 */
const RECALL_INTENT = /(还记得|记得|记不记得|上次|之前|我说过|忘了吗|我说的话)/

/** 像在问自己的事：触发向量兜底，避免每句话都算 embedding */
const SELF_REFERENCE = /(我|咱|本人|最近)/

/** 向量兜底的余弦阈值（可用 MEMORY_VEC_THRESHOLD 调） */
const VEC_THRESHOLD = Number(process.env.MEMORY_VEC_THRESHOLD ?? 0.6)

/**
 * 召回：关键词优先，不足时用向量兜底，再不足才按时间取最近。
 *
 * 为什么这样分层：
 *  - 关键词命中精确、零延迟，是主路径
 *  - 向量能救「我最近忙吗」这类不含关键词的改写，但噪音更大，只在不够用时补
 *  - 「还记得吗」这类提问关键词经常全不命中，最后用时间近的兜底
 */
export async function recallFacts(
  userId: string,
  query: string,
  limit = 3
): Promise<RecalledFact[]> {
  const text = (query || '').trim()
  if (!text) return []

  const items = await db.memoryItem.findMany({
    where: {
      kind: 'fact',
      AND: [
        { OR: [{ scope: 'user', userId }, { scope: 'global' }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      ],
    },
    select: {
      id: true,
      content: true,
      keywords: true,
      embedding: true,
      createdAt: true,
      confidence: true,
      scope: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  })

  const now = Date.now()
  const wantsRecall = RECALL_INTENT.test(text)
  const picked: RecalledFact[] = []
  const usedIds = new Set<string>()

  // 1) 关键词命中
  for (const it of items) {
    const kws = it.keywords.split(' ').filter(Boolean)
    let hits = 0
    for (const kw of kws) {
      if (kw && text.includes(kw)) hits++
    }
    if (hits === 0) continue

    const ageDays = (now - it.createdAt.getTime()) / 86400_000
    const fresh = ageDays <= 7 ? 0.3 : ageDays <= 30 ? 0.1 : 0
    picked.push({ id: it.id, content: it.content, score: hits + fresh + it.confidence * 0.2 })
    usedIds.add(it.id)
  }

  // 2) 向量兜底：命中的不够，且像是在问自己的事
  if (picked.length < limit && (wantsRecall || SELF_REFERENCE.test(text))) {
    const qv = await embedOne(text)
    if (qv) {
      for (const it of items) {
        if (usedIds.has(it.id) || !it.embedding) continue
        const cos = cosine(qv, bytesToVec(it.embedding as Uint8Array))
        if (cos >= VEC_THRESHOLD) {
          picked.push({ id: it.id, content: it.content, score: cos * 2 })
          usedIds.add(it.id)
        }
      }
    }
  }

  // 3) 仍不够且是显式回忆 → 按时间取最近的（不依赖关键词）
  if (picked.length < limit && wantsRecall) {
    for (const it of items) {
      if (usedIds.has(it.id)) continue
      const ageDays = (now - it.createdAt.getTime()) / 86400_000
      const fresh = ageDays <= 7 ? 0.6 : ageDays <= 30 ? 0.4 : 0.2
      picked.push({ id: it.id, content: it.content, score: fresh + it.confidence * 0.2 })
      usedIds.add(it.id)
    }
  }

  picked.sort((a, b) => b.score - a.score)
  const top = picked.slice(0, limit)

  // 记录被召回（用于后续统计与"最近提到过"）
  if (top.length) {
    await db.memoryItem
      .updateMany({
        where: { id: { in: top.map((t) => t.id) } },
        data: { lastUsedAt: new Date(), usedCount: { increment: 1 } },
      })
      .catch(() => {})
  }

  return top
}

/**
 * 拼成注入用的上下文片段。
 *
 * 实测结论（4B int4）：
 *  - 「你知道对方……」→ 模型不采纳，甚至答「我记不得」
 *  - 「[对方的情况]」+ 指令块 → 会被逐字复述
 *  - 「你记得对方说过……」→ 自然引用，问答都能命中 ✅
 * 所以固定用最后一种措辞，并限制长度避免破坏短句人设。
 */
export function formatMemoryBlock(facts: RecalledFact[]): string {
  if (!facts.length) return ''
  const joined = facts.map((f) => f.content).join('；')
  const block = `你记得对方说过：${joined}。`
  return block.length > 110 ? block.slice(0, 110) + '…' : block
}

/** 调试用：列出某用户的全部记忆 */
export async function listMemories(userId: string) {
  return db.memoryItem.findMany({
    where: { OR: [{ scope: 'user', userId }, { scope: 'global' }] },
    orderBy: [{ createdAt: 'desc' }],
    select: {
      id: true,
      scope: true,
      kind: true,
      content: true,
      keywords: true,
      confidence: true,
      expiresAt: true,
      createdAt: true,
      lastUsedAt: true,
      usedCount: true,
    },
    take: 100,
  })
}
