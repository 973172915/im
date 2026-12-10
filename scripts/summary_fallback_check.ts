// 验证摘要失败时返回 null（调用方会回退规则合并）
// 用法：AI_GATEWAY_URL=http://127.0.0.1:9999 npx tsx scripts/summary_fallback_check.ts
import { summarizeWithModel } from '../src/lib/summary'

async function main() {
  const out = await summarizeWithModel('已有提要', [
    { role: 'user', content: '我叫阿哲，养了只猫叫豆豆' },
    { role: 'assistant', content: '记住啦' },
  ])
  if (out === null) console.log('OK：网关不可用时返回 null，调用方回退规则合并')
  else console.log('FAIL：应返回 null，实际得到', out)
  process.exit(out === null ? 0 : 1)
}

main()
