/**
 * 内置 AI 用户的落库逻辑（与 ai-agents.ts 的纯配置分离，
 * 这样脚本可以不经过路径别名直接引用配置）。
 */
import { db } from './db'
import { AGENTS } from './ai-agents'

/** 幂等创建/更新内置 AI 用户，返回 username -> userId */
export async function ensureAgentUsers(): Promise<Record<string, string>> {
  const ids: Record<string, string> = {}
  for (const a of AGENTS) {
    const user = await db.user.upsert({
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
      select: { id: true, username: true },
    })
    ids[user.username] = user.id
  }
  return ids
}
