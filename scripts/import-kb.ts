/**
 * 把 docs/kb/im-manual.md 导入知识库：
 *   按 `##` 切节 → 每节按段落切成 ≤350 字的块 → 逐块编码 → 写 MemoryItem(scope=global, kind=doc)
 *
 * 用法（需 embed 服务 :9300 在跑）：
 *   npx tsx scripts/import-kb.ts
 *   npx tsx scripts/import-kb.ts --file docs/kb/im-manual.md --min-chars 40
 */
import { readFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'
import { vecToBytes } from '../src/lib/embed'

const EMBED_URL = (process.env.EMBED_URL ?? 'http://127.0.0.1:9300').replace(/\/$/, '')
const MAX_CHARS = 350
const MIN_CHARS = 40

const db = new PrismaClient()

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

interface Chunk {
  title: string
  content: string
}

/** 按 `## 标题` 切节 → 节内切句 → 合并过短的句子（句级块检索命中率远高于整节） */
export function chunkManual(md: string): Chunk[] {
  const sections: { title: string; body: string }[] = []
  const lines = md.split(/\r?\n/)
  let title = ''
  let buf: string[] = []
  for (const line of lines) {
    const m = line.match(/^##\s+(.+)$/)
    if (m) {
      if (title) sections.push({ title, body: buf.join(' ') })
      title = m[1].trim()
      buf = []
      continue
    }
    if (line.startsWith('# ')) continue // 文档大标题
    if (line.trim().startsWith('>')) continue // 引用说明不进知识库
    if (title) buf.push(line.trim())
  }
  if (title) sections.push({ title, body: buf.join(' ') })

  const chunks: Chunk[] = []
  for (const s of sections) {
    const sentences = s.body
      .split(/(?<=[。！？])/)
      .map((x) => x.trim())
      .filter(Boolean)
    let acc = ''
    for (const sent of sentences) {
      acc += sent
      // 太短的句子并入下一句，避免碎片化；够长就独立成块
      if (acc.length >= 24) {
        chunks.push({ title: s.title, content: `【${s.title}】${acc}` })
        acc = ''
      }
    }
    if (acc.trim()) {
      if (acc.length >= 8) chunks.push({ title: s.title, content: `【${s.title}】${acc.trim()}` })
      else if (chunks.length) chunks[chunks.length - 1].content += acc.trim()
    }
  }

  return chunks.filter((c) => c.content.length >= 20 && c.content.length <= 300)
}
async function embedOne(text: string): Promise<Float32Array> {
  const res = await fetch(`${EMBED_URL}/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texts: [text] }),
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`embed 服务返回 ${res.status}`)
  const data = (await res.json()) as { vectors: number[][] }
  return Float32Array.from(data.vectors[0])
}

async function main() {
  const file = arg('file', 'docs/kb/im-manual.md')
  const md = readFileSync(file, 'utf8')
  const chunks = chunkManual(md)
  console.log(`切出 ${chunks.length} 个知识块（来源 ${file}）`)

  const health = await fetch(`${EMBED_URL}/healthz`).catch(() => null)
  if (!health?.ok) {
    console.error(`embed 服务不可用：${EMBED_URL}（先启动 services/embed）`)
    process.exit(1)
  }

  // 全量重建：清掉旧的 doc 块
  const deleted = await db.memoryItem.deleteMany({ where: { scope: 'global', kind: 'doc' } })
  console.log(`清理旧知识块 ${deleted.count} 条`)

  let n = 0
  for (const c of chunks) {
    // 逐块编码（不要批量：长短混批会互相影响，实测向量会漂）
    const vec = await embedOne(c.content)
    await db.memoryItem.create({
      data: {
        scope: 'global',
        kind: 'doc',
        content: c.content,
        keywords: c.title,
        confidence: 1.0,
        embedding: vecToBytes(vec),
      },
    })
    n++
    console.log(`  [${n}/${chunks.length}] ${c.title}  ${c.content.length} 字`)
  }

  console.log(`\n导入完成：${n} 个知识块`)
  await db.$disconnect()
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/import-kb.ts')
if (isMain) {
  main().catch(async (e) => {
    console.error(e)
    await db.$disconnect()
    process.exit(1)
  })
}
