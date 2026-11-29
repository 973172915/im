// 用 Edge 无头模式 + CDP 截真实界面（自动登录 + 点开会话，不造假图）
// 用法：node scripts/screenshot.mjs [--out docs/images] [--base http://localhost:3000]
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const args = process.argv.slice(2)
const getArg = (k, d) => {
  const i = args.indexOf(k)
  return i >= 0 ? args[i + 1] : d
}
const OUT = getArg('--out', 'docs/images')
const BASE = getArg('--base', 'http://localhost:3000')
const PROFILE = join(tmpdir(), 'im-shot-' + Date.now())
const PORT = 9222

mkdirSync(OUT, { recursive: true })

const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--force-device-scale-factor=1', 'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function browserWs() {
  for (let i = 0; i < 40; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()
      if (v.webSocketDebuggerUrl) return v.webSocketDebuggerUrl
    } catch {}
    await sleep(250)
  }
  throw new Error('Edge 调试端口未就绪')
}

function connect(url) {
  const ws = new WebSocket(url)
  let nextId = 1
  const pending = new Map()
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    }
  })
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true })
    ws.addEventListener('error', rej, { once: true })
  })
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params, sessionId }))
    })
  return { ws, send, ready }
}

async function main() {
  const conn = connect(await browserWs())
  await conn.ready
  const { targetId } = await conn.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true })
  const send = (m, p) => conn.send(m, p, sessionId)
  await send('Page.enable')
  await send('Runtime.enable')

  const viewport = (width, height, mobile = false) =>
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
  const goto = async (path) => {
    await send('Page.navigate', { url: BASE + path })
    await sleep(2500)
  }
  const evalJs = async (expression) =>
    (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    const path = join(OUT, name)
    writeFileSync(path, Buffer.from(data, 'base64'))
    console.log('  saved', path)
  }

  // 1. 登录页
  await viewport(1440, 900)
  await goto('/')
  await shot('im-login.png')

  // 2. 登录 + 点开沐雪会话
  console.log('  login:', await evalJs(`(async () => {
    const r = await fetch('/api/auth/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice_demo', password: '123456' }) });
    return r.status; })()`))
  await goto('/')
  console.log('  click:', await evalJs(`(() => {
    const btn = [...document.querySelectorAll('button')]
      .find(b => (b.textContent || '').includes('沐雪') && b.offsetHeight < 200);
    if (!btn) return 'not-found';
    btn.click();
    return 'ok';
  })()`))
  await sleep(2000)

  // 3. 发几条自然对话（走 API，socket 推到已打开的会话），等 AI 回复
  const prompts = ['今天好累啊', '我养了一只猫', '你喜欢什么']
  for (const content of prompts) {
    const st = await evalJs(`(async () => {
      const d = await (await fetch('/api/conversations')).json();
      const conv = d.conversations.find(c => c.members?.some(m => m.kind === 'ai'))
        || d.conversations[0];
      if (!conv) return 'no-conv';
      const r = await fetch('/api/conversations/' + conv.id + '/messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: ${JSON.stringify(content)} }) });
      return r.status; })()`)
    console.log('  send', content, st)
    await sleep(7000)
  }
  await shot('im-chat-reply.png')
  // 4. 移动端
  await viewport(390, 844, true)
  await goto('/')
  await evalJs(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes('沐雪')&&x.offsetHeight<200); if(b) b.click(); return b ? 'ok' : 'not-found'; })()`)
  await sleep(2000)
  await shot('im-mobile.png')

  conn.ws.close()
}

main()
  .catch((e) => {
    console.error('FAILED:', e.message)
    process.exitCode = 1
  })
  .finally(async () => {
    await sleep(300)
    edge.kill()
    await sleep(500)
    try { rmSync(PROFILE, { recursive: true, force: true }) } catch {}
  })
