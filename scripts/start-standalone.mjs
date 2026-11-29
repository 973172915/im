// 跨平台启动 Next.js standalone 服务（替代 POSIX 的 NODE_ENV=x node ... | tee）
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

process.env.NODE_ENV = 'production'
process.env.PORT ||= '3000'
process.env.HOSTNAME ||= '0.0.0.0'

const entry = join(process.cwd(), '.next', 'standalone', 'server.js')
if (!existsSync(entry)) {
  console.error('[start] 找不到 .next/standalone/server.js，请先执行 npm run build')
  process.exit(1)
}

const require = createRequire(import.meta.url)
require(entry)
