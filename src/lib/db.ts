import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

// 默认只记警告/错误；需要看 SQL 时设 PRISMA_LOG=1
const log: ('query' | 'warn' | 'error')[] =
  process.env.PRISMA_LOG === '1' ? ['query', 'warn', 'error'] : ['warn', 'error']

export const db =
  globalForPrisma.prisma ??
  new PrismaClient({
    log,
  })

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db
