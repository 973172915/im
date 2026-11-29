/**
 * 调试：打印每个问题对知识块的相似度（用于校准阈值 / 决定是否加查询前缀）
 * 用法：npx tsx scripts/kb_scores.ts
 */
import { PrismaClient } from '@prisma/client'
import { embedOne, bytesToVec, cosine } from '../src/lib/embed'

const db = new PrismaClient()

const QUERIES = [
  '忘记密码怎么办？',
  '怎么加好友？',
  '怎么创建群聊？',
  '未读消息在哪里看？',
  '怎么朗读语音？',
  '忘记密码怎么办？',
  '消息发送失败怎么办？',
  '能视频通话吗？',
  '今天天气怎么样？',
]

const PREFIX = '为这个句子生成表示以用于检索相关文章：'

async function main() {
  const rows = await db.memoryItem.findMany({
    where: { scope: 'global', kind: 'doc', embedding: { not: null } },
    select: { content: true, embedding: true },
  })
  const docs = rows.map((r) => ({
    head: r.content.slice(0, 24),
    vec: bytesToVec(new Uint8Array(r.embedding as Uint8Array)),
  }))

  for (const q of QUERIES) {
    const raw = await embedOne(q)
    const withPrefix = await embedOne(PREFIX + q)
    const score = (v: Float32Array | null) =>
      docs
        .map((d) => ({ head: d.head, s: v ? cosine(v, d.vec) : 0 }))
        .sort((a, b) => b.s - a.s)
        .slice(0, 3)
    const a = score(raw)
    const b = score(withPrefix)
    console.log(`\n${q}`)
    console.log('  裸查询  ', a.map((x) => `${x.s.toFixed(3)}`).join('  '))
    console.log('  加前缀  ', b.map((x) => `${x.s.toFixed(3)}`).join('  '))
    console.log('  最佳块  ', b[0]?.head)
  }
  await db.$disconnect()
}

main().catch(async (e) => {
  console.error(e)
  await db.$disconnect()
  process.exit(1)
})
