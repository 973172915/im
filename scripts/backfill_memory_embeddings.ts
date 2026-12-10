/**
 * 给缺少向量的事实记忆补 embedding。
 *
 * 背景：向量写入是随"新事实入库"一起做的，历史数据没有。
 * 用法：npx tsx scripts/backfill_memory_embeddings.ts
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

async function main() {
  const { db } = await import('@/lib/db')
  const { embedOne, vecToBytes } = await import('@/lib/embed')

  const rows = await db.memoryItem.findMany({
    where: { kind: 'fact', embedding: null },
    select: { id: true, content: true },
    take: 500,
  })
  console.log('待补向量的事实:', rows.length)

  let ok = 0
  let failed = 0
  for (const r of rows) {
    const v = await embedOne(r.content)
    if (!v) {
      failed++
      continue
    }
    await db.memoryItem
      .update({ where: { id: r.id }, data: { embedding: vecToBytes(v) } })
      .catch(() => {})
    ok++
  }
  console.log(`补齐 ${ok} 条，失败 ${failed} 条（embed 服务不可用时会失败）`)
}

main()
