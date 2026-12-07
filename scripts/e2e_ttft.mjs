// 真实链路首字延迟：浏览器等效（socket 收 delta）
// 用法：node scripts/e2e_ttft.mjs [消息...]
import { io } from 'socket.io-client'

const WEB = 'http://127.0.0.1:3000'
const SOCKET = 'http://127.0.0.1:3003'

async function post(path, body, token) {
  const r = await fetch(WEB + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  })
  return r.json()
}

async function get(path, token) {
  const r = await fetch(WEB + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} })
  return r.json()
}

const login = await post('/api/auth/login', { username: 'alice_demo', password: '123456' })
const token = login.token
const convs = await get('/api/conversations', token)
const conv = convs.conversations.find((c) => c.members?.some((m) => m.username === 'ai_muxue'))
if (!conv) throw new Error('找不到沐雪会话')

const sock = io(SOCKET, { transports: ['websocket'] })
await new Promise((res, rej) => {
  sock.on('connect', res)
  sock.on('connect_error', rej)
})
sock.emit('user:online', { token })
await new Promise((r) => setTimeout(r, 400))

const cases = process.argv.slice(2)
const texts = cases.length ? cases : ['在吗', '今天好累啊', '能视频通话吗']

for (const text of texts) {
  const t0 = performance.now()
  let ttft = 0
  let done = 0
  const onDelta = (d) => {
    if (d.conversationId === conv.id && !ttft) ttft = performance.now() - t0
  }
  const onNew = (d) => {
    if (d.message?.conversationId === conv.id && d.message.senderKind === 'ai') done = performance.now() - t0
  }
  sock.on('message:delta', onDelta)
  sock.on('message:new', onNew)

  await post('/api/conversations/' + conv.id + '/messages', { content: text }, token)

  const deadline = Date.now() + 60000
  while (!done && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))

  sock.off('message:delta', onDelta)
  sock.off('message:new', onNew)
  console.log(
    '  ' + text.padEnd(12, ' ') +
    ' 首字 ' + String(Math.round(ttft || 0)).padStart(5) + ' ms' +
    '   整条 ' + String(Math.round(done || 0)).padStart(5) + ' ms'
  )
  await new Promise((r) => setTimeout(r, 800))
}

sock.close()
process.exit(0)
