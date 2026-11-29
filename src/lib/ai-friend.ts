/**
 * 让人类用户与所有内置 AI 好友成为好友，并保证每个 AI 都有一个单聊会话。
 *
 * 用途：新注册用户开箱即有「沐雪」（陪伴）和「小知」（说明助手）。
 */
import { db } from './db'

export async function ensureAiFriends(userId: string) {
  const agents = await db.user.findMany({
    where: { kind: 'ai' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, username: true, nickname: true },
  })

  const result: { agent: { id: string; username: string; nickname: string }; conversationId: string }[] = []

  for (const agent of agents) {
    // 双向好友：一条 accepted 记录即可（查询按两边 OR）
    await db.friendship.upsert({
      where: {
        requesterId_addresseeId: { requesterId: agent.id, addresseeId: userId },
      },
      update: { status: 'accepted' },
      create: { requesterId: agent.id, addresseeId: userId, status: 'accepted' },
    })

    // 单聊会话（已存在则复用）
    const existing = await db.conversation.findFirst({
      where: {
        type: 'single',
        AND: [
          { members: { some: { userId } } },
          { members: { some: { userId: agent.id } } },
        ],
      },
      select: { id: true },
    })

    if (existing) {
      result.push({ agent, conversationId: existing.id })
      continue
    }

    const created = await db.conversation.create({
      data: {
        type: 'single',
        members: { create: [{ userId }, { userId: agent.id }] },
      },
      select: { id: true },
    })
    result.push({ agent, conversationId: created.id })
  }

  return result
}
