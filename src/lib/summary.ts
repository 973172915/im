/**
 * 滚动摘要的模型版。
 *
 * 规则版（context.ts 的 mergeSummary）只把用户消息截 14 字拼起来，
 * 丢助手内容、断句、不归纳。模型版改成真正的"压缩"：
 *   - 输入带上 assistant 的发言
 *   - 只保留事实/偏好/约定/称呼
 *   - 输出 <= SUMMARY_MODEL_MAX_CHARS 字
 *
 * 失败返回 null，由调用方回退规则合并。
 */
const GATEWAY = (process.env.AI_GATEWAY_URL ?? 'http://127.0.0.1:9200').replace(/\/$/, '')
const TIMEOUT_MS = Number(process.env.SUMMARY_TIMEOUT_MS ?? 20000)

/** 摘要模式：rules（默认，零延迟）| model（后台异步） */
export const SUMMARY_MODE = (process.env.SUMMARY_MODE ?? 'rules').toLowerCase()
/** 模型摘要输出上限（字符） */
export const SUMMARY_MODEL_MAX_CHARS = Number(process.env.SUMMARY_MODEL_MAX_CHARS ?? 200)

export interface SummaryLine {
  role?: 'user' | 'assistant'
  content: string
}

/** 拼摘要提示词（纯函数，便于单测/脚本复用） */
export function buildSummaryPrompt(oldSummary: string, lines: SummaryLine[]): string {
  const transcript = lines
    .slice(-40)
    .map((m) => (m.role === 'assistant' ? '助手: ' : '用户: ') + m.content.replace(/\s+/g, ' ').slice(0, 200))
    .join('\n')

  return [
    '把下面的聊天记录压缩成「前情提要」，供之后的对话参考。',
    '',
    '示例：',
    '对话：用户说自己不吃辣，最近在准备考研，让助手叫他小林',
    '提要：用户叫小林，不吃辣，正在准备考研。',
    '',
    '要求：',
    `- ${SUMMARY_MODEL_MAX_CHARS} 字以内，自然成句，不要分类标签`,
    '- 保留：称呼、偏好、健康或情绪、工作或学习、约定、重要事件',
    '- 忽略寒暄、天气、重复闲聊；不要写"聊了几次/第几次"',
    '- 不要编造对话里没有的信息',
    '',
    '已有提要：' + (oldSummary.trim() || '（无）'),
    '',
    '新增对话：',
    transcript,
    '',
    '提要：',
  ].join('\n')
}

/** 调网关做摘要；失败/超时/空结果返回 null */
export async function summarizeWithModel(
  oldSummary: string,
  lines: SummaryLine[]
): Promise<string | null> {
  if (!lines.length) return null
  try {
    const res = await fetch(`${GATEWAY}/v1/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: buildSummaryPrompt(oldSummary, lines) }],
        persona: '',
        session_id: 'summary',
        max_tokens: 180,
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok || !res.body) return null

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let text = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        const line = chunk.split('\n').find((l) => l.startsWith('data:'))
        if (!line) continue
        try {
          const evt = JSON.parse(line.slice(5).trim())
          if (evt.type === 'delta' && typeof evt.text === 'string') text += evt.text
          else if (evt.type === 'error') return null
          else if (evt.type === 'done') break
        } catch {
          /* 忽略非 JSON 行 */
        }
      }
    }

    const cleaned = text
      .replace(/^前情提要[:：]/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!cleaned) return null
    return cleaned.length > SUMMARY_MODEL_MAX_CHARS
      ? cleaned.slice(0, SUMMARY_MODEL_MAX_CHARS)
      : cleaned
  } catch {
    return null
  }
}
