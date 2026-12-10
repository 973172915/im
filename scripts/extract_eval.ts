export {}
/**
 * 事实抽取对比：正则规则 vs 模型抽取。
 *
 * 用法：npx tsx scripts/extract_eval.ts
 */
const CASES: { text: string; expect: string[] }[] = [
  { text: "我叫赖椿阳，以后叫我椿阳就行", expect: ["赖椿阳"] },
  { text: "我在字节跳动上班", expect: ["字节跳动"] },
  { text: "我是做后端的，平时写 Go", expect: ["后端"] },
  { text: "我养了两只猫", expect: ["猫"] },
  { text: "我猫叫豆豆", expect: ["豆豆"] },
  { text: "最近天天加班到十一点", expect: ["加班"] },
  { text: "我压力好大，有点扛不住", expect: ["压力"] },
  { text: "最近睡得不好，老是半夜醒", expect: ["失眠|睡"] },
  { text: "我不吃辣", expect: ["辣"] },
  { text: "我喜欢爬山", expect: ["爬山"] },
  { text: "我住在杭州", expect: ["杭州"] },
  { text: "老家在福建莆田", expect: ["莆田"] },
  { text: "下个月要搬到上海", expect: ["上海"] },
  { text: "我最近在准备面试", expect: ["面试"] },
  { text: "下周三有个面试", expect: ["面试"] },
  { text: "跟朋友约了周五吃饭", expect: ["吃饭"] },
  { text: "我对花粉过敏", expect: ["过敏"] },
  { text: "我妈下周住院", expect: ["住院"] },
  { text: "我女朋友叫小雨", expect: ["小雨"] },
  { text: "今天天气不错", expect: [] },
]

async function main() {
  const { extractFacts, rememberFromMessage } = await import("@/lib/memory")
  const { extractFactsWithModel } = await import("@/lib/extract-model")

  let ruleHits = 0
  let modelHits = 0
  let modelFail = 0
  let ruleFalse = 0
  let modelFalse = 0
  let modelMs = 0
  const rows: string[] = []

  for (const c of CASES) {
    // 规则版
    const rules = extractFacts(c.text)
    const ruleText = rules.map((f) => f.content).join(" | ")
    const match = (text: string, k: string) => k.split("|").some((alt) => text.includes(alt))
    const ruleOk = c.expect.every((k) => match(ruleText, k))
    if (ruleOk) ruleHits++
    if (!c.expect.length && rules.length) ruleFalse++

    // 模型版
    const t0 = Date.now()
    const drafts = await extractFactsWithModel(c.text)
    const ms = Date.now() - t0
    modelMs += ms
    if (drafts === null) modelFail++
    const modelText = (drafts ?? []).map((d) => d.content).join(" | ")
    const modelOk = drafts !== null && c.expect.every((k) => match(modelText, k))
    if (modelOk) modelHits++
    if (!c.expect.length && (drafts ?? []).length) modelFalse++

    rows.push(
      [
        c.text.padEnd(18, " "),
        (ruleOk ? "✓" : "✗") + " " + (ruleText || "-"),
        (drafts === null ? "✗解析失败" : modelOk ? "✓" : "✗") + " " + (modelText || "-") + " (" + ms + "ms)",
      ].join(" || ")
    )
  }

  console.log("规则 vs 模型抽取（" + CASES.length + " 条）\n")
  for (const r of rows) console.log("  " + r)
  console.log(
    "\n规则命中 %d/%d，误抽 %d；模型命中 %d/%d，解析失败 %d，误抽 %d，平均耗时 %d ms",
    ruleHits, CASES.length, ruleFalse,
    modelHits, CASES.length, modelFail, modelFalse,
    Math.round(modelMs / CASES.length)
  )

  const out = await import("node:fs")
  out.writeFileSync(
    "docs/data/extract_eval.json",
    JSON.stringify(
      { cases: CASES.length, ruleHits, modelHits, modelFail, ruleFalse, modelFalse, modelMs: Math.round(modelMs / CASES.length) },
      null,
      2
    )
  )
}

main()
