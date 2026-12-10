// 摘要对比：规则拼接 vs 模型压缩（同一段对话）
// 用法：npx tsx scripts/summary_eval.ts
import { buildSummaryPrompt, summarizeWithModel, type SummaryLine } from '../src/lib/summary'

/** 规则版复刻（与 context.ts 的 mergeSummary 一致，供对照） */
function ruleMerge(oldSummary: string, lines: SummaryLine[]): string {
  const snippet = (t: string, max = 14) => {
    const s = t.replace(/\s+/g, ' ').replace(/[，。！？,.!?]/g, ' ').trim()
    return s.length > max ? s.slice(0, max) : s
  }
  const userTexts = lines.filter((m) => m.role !== 'assistant').map((m) => snippet(m.content)).filter(Boolean)
  const groups: string[] = []
  for (let i = 0; i < userTexts.length; i += 6) groups.push([...new Set(userTexts.slice(i, i + 6))].join('、'))
  const add = groups.join('；')
  let merged = oldSummary && add ? `${oldSummary}；${add}` : oldSummary || add
  if (merged.length > 300) merged = '…' + merged.slice(-299)
  return merged
}

// 40 条对话，埋 5 个关键事实
const FACTS: Record<string, string[]> = {
  猫: ['豆豆', '猫'],
  加班: ['加班'],
  咖啡: ['咖啡'],
  称呼: ['阿哲'],
  面试: ['面试'],
}

const LINES: SummaryLine[] = [
  { role: 'user', content: '你好呀，我叫阿哲，你以后叫我阿哲就行' },
  { role: 'assistant', content: '好呀阿哲，我记住啦' },
  { role: 'user', content: '我最近养了一只猫，叫豆豆，特别黏人' },
  { role: 'assistant', content: '哇豆豆听起来好可爱' },
  { role: 'user', content: '最近公司项目赶，连续加班到十一点' },
  { role: 'assistant', content: '那也太累了，注意休息' },
  { role: 'user', content: '我不喜欢喝咖啡，喝完心慌' },
  { role: 'assistant', content: '那就不喝，可以试试热牛奶' },
  { role: 'user', content: '下周三有个面试，有点紧张' },
  { role: 'assistant', content: '面试前深呼吸，你一定可以的' },
]
// 再补 30 条填充对话，制造溢出量
for (let i = 0; i < 15; i++) {
  LINES.push({ role: 'user', content: `今天天气不错，出去走了走，顺便聊点别的第${i + 1}次` })
  LINES.push({ role: 'assistant', content: `听起来挺好的，第${i + 1}次散步也要注意安全哦` })
}

async function main() {
  console.log('对话条数:', LINES.length)
  const rule = ruleMerge('', LINES)
  const t0 = Date.now()
  const model = await summarizeWithModel('', LINES)
  const modelMs = Date.now() - t0

  const check = (s: string) =>
    Object.entries(FACTS).map(([k, words]) => `${k}:${words.some((w) => s.includes(w)) ? '✓' : '✗'}`).join(' ')

  console.log('\n=== 规则版 ===')
  console.log('长度:', rule.length)
  console.log(check(rule))
  console.log(rule)

  console.log('\n=== 模型版 ===')
  console.log('长度:', model?.length ?? 0, '耗时:', modelMs, 'ms')
  if (model) {
    console.log(check(model))
    console.log(model)
  } else {
    console.log('（模型摘要失败，会回退规则）')
  }
}

main()
