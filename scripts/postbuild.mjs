// 把 Next.js standalone 产物需要的静态资源拷进去（跨平台，替代 cp -r）
// 用法：npm run build 会自动执行
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = process.cwd()
const standalone = join(root, '.next', 'standalone')

if (!existsSync(standalone)) {
  console.log('[postbuild] 未发现 .next/standalone（未启用 output: standalone？），跳过')
  process.exit(0)
}

const jobs = [
  [join(root, '.next', 'static'), join(standalone, '.next', 'static')],
  [join(root, 'public'), join(standalone, 'public')],
]

for (const [from, to] of jobs) {
  if (!existsSync(from)) {
    console.log(`[postbuild] 跳过（不存在）: ${from}`)
    continue
  }
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, { recursive: true, force: true })
  console.log(`[postbuild] ${from} -> ${to}`)
}
