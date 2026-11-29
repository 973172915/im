/**
 * 创建/更新内置 AI 好友（沐雪 + 小知），并给所有人类用户补齐好友关系和单聊。
 *
 * 用法：
 *   npx tsx scripts/seed-agents.ts
 *
 * 幂等：可反复执行，不会产生重复的 AI 用户或会话。
 */
import { PrismaClient } from '@prisma/client'
import { AGENTS } from '../src/lib/ai-agents'

const db = new PrismaClient()

async function main() {
  // 1. AI 用户
  for (const a of AGENTS) {
    await db.user.upsert({
      where: { username: a.username },
      update: { nickname: a.nickname, persona: a.persona, bio: a.bio, kind: 'ai' },
      create: {
        username: a.username,
        nickname: a.nickname,
        avatarColor: a.avatarColor,
        bio: a.bio,
        persona: a.persona,
        kind: 'ai',
        password: 'ai-no-login',
      },
    })
    console.log(`  agent ${a.username}（${a.nickname}）OK`)
  }

  const agents = await db.user.findMany({
    where: { kind: 'ai' },
    select: { id: true, username: true, nickname: true },
  })
  const humans = await db.user.findMany({
    where: { kind: 'human' },
    select: { id: true, username: true },
  })

  // 2. 给每个人类用户补齐好友 + 单聊
  let pairs = 0
  for (const h of humans) {
    for (const agent of agents) {
      await db.friendship.upsert({
        where: { requesterId_addresseeId: { requesterId: agent.id, addresseeId: h.id } },
        update: { status: 'accepted' },
        create: { requesterId: agent.id, addresseeId: h.id, status: 'accepted' },
      })

      const existing = await db.conversation.findFirst({
        where: {
          type: 'single',
          AND: [
            { members: { some: { userId: h.id } } },
            { members: { some: { userId: agent.id } } },
          ],
        },
        select: { id: true },
      })
      if (!existing) {
        await db.conversation.create({
          data: { type: 'single', members: { create: [{ userId: h.id }, { userId: agent.id }] } },
        })
      }
      pairs++
    }
  }

  console.log(`\n完成：${agents.length} 个 AI 好友，${humans.length} 个人类用户，补齐 ${pairs} 对关系`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => void db.$disconnect())
