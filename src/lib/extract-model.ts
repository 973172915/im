/**
 * 模型版事实抽取：让 4B 直接读一句话，输出结构化事实 JSON。
 *
 * 与规则版（memory.ts 的 RULES）对比：
 *  - 规则：0 延迟、稳定，但只认固定句式，漏抽多
 *  - 模型：能处理"我最近在准备面试""搬去上海了"这类改写，但慢、可能输出非法 JSON
 *
 * 因此：默认模型抽取，解析失败自动回退规则（调用方负责）。
 */
const GATEWAY = (process.env.AI_GATEWAY_URL ?? 'http://127.0.0.1:9200').replace(/\/$/, '')
const TIMEOUT_MS = Number(process.env.EXTRACT_TIMEOUT_MS ?? 25000)

/** 抽取模式：model（默认）| rules */
export const EXTRACT_MODE = (process.env.EXTRACT_MODE ?? 'model').toLowerCase()
/** 只处理短句，过长没有抽取价值 */
const MAX_INPUT_CHARS = 200

export interface FactDraft {
  type: string
  content: string
  keywords: string[]
  ttlDays: number | null
  confidence: number
}

/** 允许的事实类型（用于同类型语义去重） */
export const FACT_TYPES = [
  "name", "company", "job", "address", "pet", "petname",
  "like", "dislike", "sleep", "overtime", "tired",
  "appointment", "interview", "family", "health", "other",
]

export function buildExtractPrompt(text: string): string {
  return [
    "从用户这句话里抽取值得长期记住的事实，只输出 JSON 数组。没有值得记的就输出 []。",
    "",
    "每个元素字段：type、content（一句话，第三人称）、keywords（2-4 个召回关键词）、ttl_days（永久填 null，短期填天数）",
    "type 只能取：" + FACT_TYPES.join(" / "),
    "只输出 JSON，不要解释、不要 markdown 代码块。",
    "",
    "示例：",
    "输入：我叫阿哲，养了只猫叫豆豆",
    '输出：[{"type":"name","content":"名字叫阿哲","keywords":["名字","叫我","称呼"],"ttl_days":null},{"type":"petname","content":"猫的名字叫豆豆","keywords":["猫","名字","宠物"],"ttl_days":null}]',
    "输入：最近天天加班到十一点",
    '输出：[{"type":"overtime","content":"最近经常加班或熬夜，比较累","keywords":["加班","熬夜","累"],"ttl_days":14}]',
    "输入：今天天气不错",
    "输出：[]",
    "",
    "输入：" + text.slice(0, MAX_INPUT_CHARS),
    "输出：",
  ].join("\n")
}

/** 从模型输出里解析事实数组；解析失败返回 null（调用方回退规则） */
export function parseFactsJson(raw: string): FactDraft[] | null {
  const cleaned = (raw || "").replace(/```json/gi, "").replace(/```/g, "").trim()
  const start = cleaned.indexOf("[")
  const end = cleaned.lastIndexOf("]")
  if (start < 0 || end <= start) return null

  let arr: unknown
  try {
    arr = JSON.parse(cleaned.slice(start, end + 1))
  } catch {
    return null
  }
  if (!Array.isArray(arr)) return null

  const out: FactDraft[] = []
  for (const item of arr) {
    if (!item || typeof item !== "object") continue
    const o = item as Record<string, unknown>
    const content = typeof o.content === "string" ? o.content.trim() : ""
    if (!content || content.length > 60) continue

    const kws = Array.isArray(o.keywords)
      ? o.keywords.filter((k): k is string => typeof k === "string").map((k) => k.trim()).filter(Boolean).slice(0, 5)
      : []
    const ttlRaw = o.ttl_days
    const ttlDays =
      typeof ttlRaw === "number" && Number.isFinite(ttlRaw)
        ? Math.max(1, Math.min(365, Math.round(ttlRaw)))
        : null

    const type = typeof o.type === "string" && FACT_TYPES.includes(o.type) ? o.type : "other"

    out.push({
      type,
      content,
      keywords: kws.length ? kws : [content.slice(0, 2)],
      ttlDays,
      confidence: 0.8,
    })
  }
  return out
}

/** 调网关抽取；失败/超时返回 null */
export async function extractFactsWithModel(text: string): Promise<FactDraft[] | null> {
  const input = (text || "").trim()
  if (!input || input.length > MAX_INPUT_CHARS) return null

  try {
    const res = await fetch(`${GATEWAY}/v1/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: buildExtractPrompt(input) }],
        persona: "",
        session_id: "extract",
        max_tokens: 220,
        temperature: 0.0,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok || !res.body) return null

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    let raw = ""
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        const line = chunk.split("\n").find((l) => l.startsWith("data:"))
        if (!line) continue
        try {
          const evt = JSON.parse(line.slice(5).trim())
          if (evt.type === "delta" && typeof evt.text === "string") raw += evt.text
          else if (evt.type === "error") return null
          else if (evt.type === "done") break
        } catch {
          /* 忽略非 JSON 行 */
        }
      }
    }
    return parseFactsJson(raw)
  } catch {
    return null
  }
}
