/**
 * 事实记忆的抽取覆盖 + 召回评测。
 *
 * 两件事分开测：
 *  - coverage：这条事实是否被规则抽出来（抽不出 → 召回再好也没用）
 *  - recall@3：查询能否把它召回
 *
 * 用法：npx tsx scripts/recall_eval.ts
 */
import { readFileSync } from 'node:fs'

if (!process.env.DATABASE_URL) {
  try {
    const env = readFileSync('.env', 'utf8')
    const m = env.match(/^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m)
    if (m) process.env.DATABASE_URL = m[1]
  } catch {
    /* 忽略 */
  }
}

interface Case {
  /** 期望抽出的事实文本（与规则产出一致） */
  fact: string
  /** 用户原话（可能多句） */
  seeds: string[]
  /** 查询：直问 + 改写各至少一条 */
  queries: string[]
}

const CASES: Case[] = [
  {
    fact: '最近经常加班或熬夜，比较累',
    seeds: ['我最近天天加班到十一点'],
    queries: ['我最近加班多吗', '我最近忙吗'],
  },
  {
    fact: '最近压力偏大，容易觉得累',
    seeds: ['最近压力好大，有点扛不住'],
    queries: ['我压力大吗', '我最近是不是很辛苦'],
  },
  {
    fact: '最近睡眠不太好',
    seeds: ['最近总是失眠，睡不着'],
    queries: ['我睡眠怎么样', '我睡得好吗'],
  },
  {
    fact: '职业是程序员',
    seeds: ['我是一名程序员'],
    queries: ['你是做什么工作的', '我干哪行的'],
  },
  {
    fact: '在字节跳动工作',
    seeds: ['我在字节跳动工作'],
    queries: ['我在哪上班', '我在哪家公司'],
  },
  {
    fact: '名字叫阿哲',
    seeds: ['我叫阿哲'],
    queries: ['我叫什么名字', '别人怎么称呼我'],
  },
  {
    fact: '不喜欢喝咖啡',
    seeds: ['我不喜欢喝咖啡'],
    queries: ['我不喜欢什么', '我讨厌啥'],
  },
  {
    fact: '喜欢爬山',
    seeds: ['我喜欢爬山'],
    queries: ['我喜欢干什么', '我爱好什么'],
  },
  {
    fact: '养了只猫',
    seeds: ['我养了只猫'],
    queries: ['我养了什么宠物', '我养猫了吗'],
  },
  // 以下 4 条当前规则抽不出来，用来量化"抽取缺口"
  {
    fact: '住在杭州',
    seeds: ['我住在杭州'],
    queries: ['我住哪', '我在哪个城市'],
  },
  {
    fact: '猫的名字叫豆豆',
    seeds: ['我的猫叫豆豆'],
    queries: ['我猫叫什么', '我家猫名字'],
  },
  {
    fact: '约了周五吃饭',
    seeds: ['我跟朋友约了周五吃饭'],
    queries: ['我周五有安排吗', '我最近有什么约定'],
  },
  {
    fact: '下周三有面试',
    seeds: ['我下周三有个面试'],
    queries: ['我最近有什么面试', '我下周要干嘛'],
  },
]

async function main() {
  const { db } = await import('@/lib/db')
  const { rememberFromMessage, recallFacts, listMemories } = await import('@/lib/memory')

  const stamp = Date.now()
  const user = await db.user.create({
    data: {
      username: `recall_eval_${stamp}`,
      password: 'x',
      nickname: '评测用户',
      kind: 'human',
    },
  })

  try {
    for (const c of CASES) {
      for (const s of c.seeds) await rememberFromMessage(user.id, s)
    }

    // 干扰项：无关消息产生的事实（如果有）
    const noise = ['今天天气不错', '刚吃完饭有点撑', '在吗', '哈哈', '周末想去走走']
    for (const n of noise) await rememberFromMessage(user.id, n)

    const all = (await listMemories(user.id)).filter((m) => m.kind === 'fact')
    const contents = all.map((m) => m.content)
    const total = CASES.length
    let covered = 0
    let recalled = 0
    const misses: string[] = []
    const uncovered: string[] = []

    for (const c of CASES) {
      const has = contents.some((x) => x.includes(c.fact))
      if (has) covered++
      else uncovered.push(c.fact)

      for (const q of c.queries) {
        const top = await recallFacts(user.id, q, 3)
        const hit = top.some((t) => t.content.includes(c.fact))
        if (hit) {
          recalled++
        } else {
          misses.push(`${q}  →  期望「${c.fact}」，实得 [${top.map((t) => t.content).join(' | ') || '空'}]`)
        }
      }
    }

    const qTotal = CASES.reduce((n, c) => n + c.queries.length, 0)
    console.log('\n=== 抽取覆盖 ===')
    console.log(`  ${covered}/${total} = ${((covered / total) * 100).toFixed(0)}%`)
    if (uncovered.length) console.log('  未抽出：', uncovered.join('、'))

    console.log('\n=== 召回 recall@3 ===')
    console.log(`  ${recalled}/${qTotal} = ${((recalled / qTotal) * 100).toFixed(0)}%`)
    if (misses.length) {
      console.log('\n  未召回：')
      for (const m of misses) console.log('   -', m)
    }

    // 负例：闲聊/与记忆无关的问题，不应召回（或只召回极少）
    const NEGATIVES = [
      "今天天气不错",
      "晚安",
      "你真好",
      "在吗",
      "给我讲个笑话",
      "我今天吃了火锅",
      "帮我写个请假条",
    ]
    let negHits = 0
    const negDetail: string[] = []
    for (const q of NEGATIVES) {
      const top = await recallFacts(user.id, q, 3)
      if (top.length) {
        negHits++
        negDetail.push(`${q} → ${top.map((t) => t.content).join(" | ")}`)
      }
    }
    console.log("\n=== 负例误召回 ===")
    console.log(`  ${negHits}/${NEGATIVES.length} 条闲聊召回了记忆`)
    for (const d of negDetail) console.log("   -", d)
    console.log('\n=== 抽取到的事实（' + contents.length + ' 条）===')
    for (const m of contents.slice(0, 20)) console.log('  -', m)
  } finally {
    await db.user.delete({ where: { id: user.id } }).catch(() => {})
  }
}

main()
