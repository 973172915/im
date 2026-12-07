/**
 * 意图识别：模型优先，规则兜底。
 *
 * 背景（见 docs/intent-ab.md）：24 条标注上
 *   规则 79% / 0 ms；模型 96% / 端侧约 650 ms（流式取标签即停）
 * 因此默认用模型，只有超时/网关不可用时回退规则，保证不会比原来更差。
 *
 * 环境变量：
 *   INTENT_MODE=rules|model   默认 model
 *   INTENT_TIMEOUT_MS         默认 2500（超时即回退规则）
 */
const GATEWAY = (process.env.AI_GATEWAY_URL ?? 'http://127.0.0.1:9200').replace(/\/$/, '')
const MODE = (process.env.INTENT_MODE ?? 'model').toLowerCase()
const TIMEOUT_MS = Number(process.env.INTENT_TIMEOUT_MS ?? 2500)

export type IntentLabel = 'howto' | 'recall' | 'chat'

const HOWTO = /怎么|怎样|如何|在哪|哪里|能不能|可不可以|支持|请问|求助/
const PRODUCT =
  /好友|群聊|建群|拉人|消息|未读|已读|朗读|语音|声音|记忆|注册|登录|密码|头像|设置|离线|在线|说明|手册|历史记录|导出|视频通话|邀请/
const RECALL = /(还记得|记得|记不记得|上次|之前|我说过|忘了吗|我说的话|聊过|那次)/

/** 规则版（兜底用；也是模型不可用时的降级路径） */
export function ruleIntent(text: string): IntentLabel {
  const t = text ?? ''
  if (HOWTO.test(t) && PRODUCT.test(t)) return 'howto'
  if (RECALL.test(t)) return 'recall'
  return 'chat'
}

const cache = new Map<string, IntentLabel>()
const MAX_CACHE = 200

export interface IntentResult {
  label: IntentLabel
  source: 'model' | 'rules' | 'cache'
}

/**
 * 分类一条用户消息。
 * 走模型时调用网关 /v1/intent（网关内部流式取标签即停）。
 */
export async function classifyIntent(text: string): Promise<IntentResult> {
  const t = (text ?? '').trim()
  if (!t) return { label: 'chat', source: 'rules' }
  if (MODE !== 'model') return { label: ruleIntent(t), source: 'rules' }

  const key = t.slice(0, 80)
  const hit = cache.get(key)
  if (hit) return { label: hit, source: 'cache' }

  try {
    const res = await fetch(`${GATEWAY}/v1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: t }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (res.ok) {
      const data = (await res.json()) as { label?: string }
      const label = data.label as IntentLabel | undefined
      if (label === 'howto' || label === 'recall' || label === 'chat') {
        if (cache.size >= MAX_CACHE) cache.clear()
        cache.set(key, label)
        return { label, source: 'model' }
      }
    }
  } catch {
    // 超时或网关不可用 → 规则兜底，行为不比改造前差
  }
  return { label: ruleIntent(t), source: 'rules' }
}
