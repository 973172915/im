export {}
/**
 * 模型抽取的"措辞漂移"去重验证：同一件事用不同说法说两遍，应该只留一条。
 *
 * 用法：npx tsx scripts/extract_dedup_check.ts
 */
async function main() {
  const { db } = await import("@/lib/db")
  const { rememberFromMessage } = await import("@/lib/memory")

  const stamp = Date.now()
  const user = await db.user.create({
    data: { username: `dedup_check_${stamp}`, password: "x", nickname: "去重检查", kind: "human" },
  })

  try {
    await rememberFromMessage(user.id, "我在字节跳动上班")
    await rememberFromMessage(user.id, "我在字节跳动工作，做推荐")
    await rememberFromMessage(user.id, "我养了只猫叫豆豆")
    await rememberFromMessage(user.id, "我的猫名叫豆豆")

    const rows = await db.memoryItem.findMany({
      where: { userId: user.id, kind: "fact" },
      select: { content: true },
      orderBy: { createdAt: "asc" },
    })
    console.log("最终事实条数:", rows.length)
    for (const r of rows) console.log("  -", r.content)
  } finally {
    await db.user.delete({ where: { id: user.id } }).catch(() => {})
  }
}

main()
