const { spawn } = require('child_process')
const { createHmac, randomBytes } = require('crypto')
const fs = require('fs')
const puppeteer = require('../e2e/node_modules/puppeteer-core')

const root = __dirname + '/../..'
const repo = root + '/..'
const sfuDir = repo + '/sfu'
const webPort = 5175
const sfuPort = 9002
const udpPort = 19002
const oldPort = 9012
const secret = 'b-chat-test-secret-do-not-use-0123456789'
const room = '123456789'
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const people = [
  { pid: 11, name: '甲' },
  { pid: 12, name: '乙' },
  { pid: 13, name: '丙' }
]

function b64url(buf) {
  return Buffer.from(buf).toString('base64url')
}

function signTicket(claims) {
  const payload = Buffer.from(JSON.stringify({
    exp: claims.exp,
    jti: claims.jti,
    name: claims.name,
    pid: claims.pid,
    room: claims.room,
    uid: claims.uid
  }))
  const mac = createHmac('sha256', secret).update('v1.' + b64url(payload)).digest()
  return 'v1.' + b64url(payload) + '.' + b64url(mac)
}

function ticketFor(person) {
  const exp = Math.floor(Date.now() / 1000) + 180
  return signTicket({
    exp,
    jti: randomBytes(16).toString('hex'),
    name: person.name,
    pid: person.pid,
    room,
    uid: person.pid
  })
}

function pageURL(person) {
  const members = people
    .filter((item) => item.pid !== person.pid)
    .map((item) => `${item.pid}:${item.name}`)
    .join(',')
  const query = new URLSearchParams({
    pid: String(person.pid),
    name: person.name,
    room,
    ticket: ticketFor(person),
    sfu: `ws://127.0.0.1:${sfuPort}/ws`,
    members
  })
  return `http://127.0.0.1:${webPort}/chat-harness.html?${query}`
}

function listen(page) {
  const received = []
  const sent = []
  return page.createCDPSession().then(async (cdp) => {
    await cdp.send('Network.enable')
    cdp.on('Network.webSocketFrameReceived', (event) => received.push(event.response.payloadData))
    cdp.on('Network.webSocketFrameSent', (event) => sent.push(event.response.payloadData))
    return { received, sent }
  })
}

async function openChat(page, person) {
  const frames = await listen(page)
  page.on('pageerror', (err) => console.error('pageerror', person.name, err.message))
  page.on('response', (res) => {
    if (res.status() >= 400) console.error(res.status(), person.name, res.url())
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') console.error('console', person.name, msg.text())
  })
  await page.goto(pageURL(person), { waitUntil: 'domcontentloaded' })
  try {
    await page.waitForSelector('[data-ready="1"]', { timeout: 15000 })
  } catch (err) {
    const body = await page.evaluate(() => document.body.innerText.slice(0, 800)).catch(() => '')
    console.error('not ready', person.name, body)
    throw err
  }
  const error = await page.$eval('[data-ready]', (el) => el.getAttribute('data-error') || '')
  if (error) throw new Error(`${person.name} failed to join: ${error}`)
  await press(page, '[data-testid=chat-open]')
  await page.waitForSelector('[data-testid=chat-target]')
  return frames
}

async function texts(page) {
  return page.$$eval('[data-testid=chat-text]', (nodes) => nodes.map((node) => node.textContent))
}

async function fill(page, text) {
  await page.$eval('[data-testid=chat-draft]', (el, value) => {
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, text)
}

function step(name) {
  console.log('step', name)
}

async function press(page, selector) {
  await page.waitForSelector(selector, { timeout: 8000 })
  await page.$eval(selector, (el) => el.click())
}

async function waitText(page, value) {
  await page.waitForFunction((expected) => {
    return [...document.querySelectorAll('[data-testid=chat-text]')].some((node) => node.textContent.includes(expected))
  }, { timeout: 8000 }, value)
}

function cleanEnv(extra) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('SFU_') || key.startsWith('FLOW_') || key.startsWith('VITE_')) delete env[key]
  }
  return { ...env, ...extra }
}

function spawnLogged(command, args, extra, cwd, name) {
  const child = spawn(command, args, {
    cwd,
    env: cleanEnv(extra),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
  const log = `/tmp/flow-b-chat-${name}.log`
  fs.writeFileSync(log, '')
  const write = (chunk) => fs.appendFileSync(log, chunk)
  child.stdout.on('data', write)
  child.stderr.on('data', write)
  return child
}

async function main() {
  const occupied = await new Promise((resolve) => {
    const check = spawn('lsof', ['-nP', `-iTCP:${webPort}`, `-iTCP:${sfuPort}`, `-iTCP:${oldPort}`, `-iUDP:${udpPort}`])
    let out = ''
    check.stdout.on('data', (chunk) => { out += chunk })
    check.on('exit', () => resolve(out.trim()))
  })
  if (occupied) throw new Error('isolated port is already in use\n' + occupied)

  const build = spawn('go', ['build', '-o', '/tmp/flow-b-chat-sfu', './cmd/server'], {
    cwd: sfuDir,
    env: { ...process.env, GOTOOLCHAIN: 'local' },
    stdio: 'inherit'
  })
  const built = await new Promise((resolve) => build.on('exit', resolve))
  if (built !== 0) throw new Error('sfu build exited ' + built)

  const sfu = spawnLogged('/tmp/flow-b-chat-sfu', [], {
    SFU_PORT: String(sfuPort),
    SFU_BIND: '127.0.0.1',
    SFU_ADMISSION_LOCAL: '1',
    SFU_ADMISSION_SECRET: secret,
    SFU_INTERNAL_TOKEN: 'b-chat-internal-token-do-not-use',
    SFU_UDP_MUX_PORT: String(udpPort),
    GOTOOLCHAIN: 'local'
  }, sfuDir, 'sfu')
  const web = spawnLogged('npx', ['vite', '--port', String(webPort), '--strictPort', '--host', '127.0.0.1'], {
    VITE_API_PROXY: 'http://127.0.0.1:8082',
    VITE_SFU_PROXY: `http://127.0.0.1:${sfuPort}`
  }, root, 'web')
  const children = [sfu, web]
  const stop = () => {
    for (const child of children) {
      try { process.kill(-child.pid, 'SIGTERM') } catch { child.kill('SIGTERM') }
    }
  }
  try {
    await waitFor(`http://127.0.0.1:${webPort}/chat-harness.html`)
    await waitFor(`http://127.0.0.1:${sfuPort}/health`)
    const browser = await puppeteer.launch({
      executablePath: chrome,
      headless: 'new',
      protocolTimeout: 20000,
      args: ['--no-sandbox']
    })
    try {
      const warmup = await browser.newPage()
      await warmup.goto(`http://127.0.0.1:${webPort}/chat-harness.html`, { waitUntil: 'networkidle0' })
      await warmup.close()
      const [pageA, pageB, pageC] = await Promise.all([browser.newPage(), browser.newPage(), browser.newPage()])
      const [framesA, framesB, framesC] = await Promise.all([
        openChat(pageA, people[0]),
        openChat(pageB, people[1]),
        openChat(pageC, people[2])
      ])

      step('drafts')
      await fill(pageA, '全体草稿')
      await press(pageA, '[data-testid=chat-member-12]')
      await fill(pageA, '私下草稿')
      const directDraft = await pageA.$eval('[data-testid=chat-draft]', (el) => el.value)
      const directLabel = await pageA.$eval('[data-testid=chat-target]', (el) => el.textContent)
      await press(pageA, '[data-testid=chat-member-room]')
      const roomDraft = await pageA.$eval('[data-testid=chat-draft]', (el) => el.value)
      if (directDraft !== '私下草稿' || roomDraft !== '全体草稿' || !directLabel.includes('乙')) {
        throw new Error(`drafts diverged: ${directDraft} / ${roomDraft} / ${directLabel}`)
      }

      await press(pageA, '[data-testid=chat-member-room]')
      await pageA.$eval('[data-testid=chat-draft]', (el) => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
      })
      const duringComposition = await texts(pageA)
      if (duringComposition.some((line) => line.includes('全体草稿'))) {
        throw new Error('Enter during composition sent the draft')
      }

      step('public')
      await fill(pageA, '公开三端一致')
      await press(pageA, '[data-testid=chat-send]')
      await waitText(pageB, '公开三端一致')
      await waitText(pageC, '公开三端一致')
      await waitText(pageA, '公开三端一致')
      const publicLines = await Promise.all([texts(pageA), texts(pageB), texts(pageC)])
      if (publicLines.some((lines) => !lines.includes('公开三端一致'))) {
        throw new Error('public text diverged ' + JSON.stringify(publicLines))
      }

      await press(pageA, '[data-emoji="😀"]')
      await press(pageA, '[data-testid=chat-send]')
      await waitText(pageB, '😀')
      await waitText(pageC, '😀')

      step('private')
      await press(pageA, '[data-testid=chat-member-12]')
      await fill(pageA, '仅给乙的私聊')
      await press(pageA, '[data-testid=chat-send]')
      await press(pageB, '[data-testid=chat-member-11]')
      await waitText(pageB, '仅给乙的私聊')
      await pageB.waitForFunction(() => {
        return [...document.querySelectorAll('[data-testid=chat-line]')].some((line) => line.textContent.includes('甲') && line.textContent.includes('仅给乙的私聊'))
      }, { timeout: 8000 })
      const privateSent = framesA.sent.filter((frame) => frame.includes('仅给乙的私聊'))
      if (privateSent.length !== 1 || privateSent.some((frame) => frame.includes('senderParticipantId'))) {
        throw new Error('sender frame was not one direct chat without a declared sender')
      }
      if (!framesB.received.some((frame) => frame.includes('仅给乙的私聊') && frame.includes('"senderParticipantId":11'))) {
        throw new Error('recipient frame did not carry the admitted sender')
      }
      const cText = await pageC.evaluate(() => document.body.innerText)
      const cPrivate = framesC.received.filter((frame) => frame.includes('仅给乙的私聊') || frame.includes('direct-'))
      if (cText.includes('仅给乙的私聊') || framesC.received.some((frame) => frame.includes('仅给乙的私聊'))) {
        throw new Error('third client received the private message ' + JSON.stringify(cPrivate))
      }

      step('unread')
      await press(pageB, '[data-testid=chat-open]')
      await fill(pageA, '未读里不显示')
      await press(pageA, '[data-testid=chat-send]')
      await pageB.waitForSelector('[data-testid=chat-unread]')
      const badge = await pageB.$eval('[data-testid=chat-unread]', (el) => el.textContent)
      const entry = await pageB.$eval('[data-testid=chat-open]', (el) => el.innerText)
      if (badge !== '1' || entry.includes('未读里不显示')) {
        throw new Error(`unread leaked text: ${badge} ${entry}`)
      }

      const dedupId = 'dedup-browser-01'
      await pageA.evaluate((id) => {
        const body = {
          v: 1,
          scope: 'direct',
          recipientParticipantId: 12,
          clientMessageId: id,
          text: '只出现一次',
          legacy: false
        }
        window.__flowChat.client.sendChat(body)
        window.__flowChat.client.sendChat(body)
      }, dedupId)
      await press(pageB, '[data-testid=chat-open]')
      await press(pageB, '[data-testid=chat-member-11]')
      await waitText(pageB, '只出现一次')
      const dedupLines = (await texts(pageB)).filter((line) => line === '只出现一次')
      const dedupFrames = framesB.received.filter((frame) => frame.includes(dedupId))
      if (dedupLines.length !== 1 || dedupFrames.length !== 1) {
        throw new Error(`dedup failed lines=${dedupLines.length} frames=${dedupFrames.length}`)
      }

      step('leave')
      await press(pageA, '[data-testid=chat-member-12]')
      await fill(pageA, '等你回来')
      await pageB.evaluate(() => {
        window.__flowChat.client.suppressReconnect()
        window.__flowChat.client.ws.close()
      })
      await pageA.waitForFunction(() => {
        const notice = document.querySelector('[data-testid=chat-notice]')
        return notice && notice.textContent.includes('草稿已保留')
      }, { timeout: 8000 })
      const kept = await pageA.$eval('[data-testid=chat-draft]', (el) => el.value)
      if (kept !== '等你回来') throw new Error('draft was cleared when the recipient left: ' + kept)
      const before = (await texts(pageA)).length
      await press(pageA, '[data-testid=chat-send]')
      const after = (await texts(pageA)).length
      if (after !== before) throw new Error('a send to a departed recipient was stored as sent')
      await pageA.evaluate(() => {
        window.__flowChat.client.sendChat({
          v: 1,
          scope: 'direct',
          recipientParticipantId: 12,
          clientMessageId: 'left-browser-01',
          text: '服务器应拒绝',
          legacy: false
        })
      })
      await pageA.waitForFunction(() => {
        return (window.__flowFrames || '').includes('recipient_left')
      }, { timeout: 2000 }).catch(() => {})
      const leftFrame = framesA.received.some((frame) => frame.includes('"status":"recipient_left"') && frame.includes('left-browser-01'))
      if (!leftFrame) throw new Error('server did not report recipient_left')

      const pageB2 = await browser.newPage()
      const framesB2 = await openChat(pageB2, people[1])
      const reconnectId = 'reconnect-browser-1'
      await pageA.evaluate((id) => {
        window.__flowChat.client.sendChat({
          v: 1,
          scope: 'direct',
          recipientParticipantId: 12,
          clientMessageId: id,
          text: '新连接才收到',
          legacy: false
        })
      }, reconnectId)
      await press(pageB2, '[data-testid=chat-member-11]')
      await waitText(pageB2, '新连接才收到')
      if (framesB.received.some((frame) => frame.includes(reconnectId)) || !framesB2.received.some((frame) => frame.includes(reconnectId))) {
        throw new Error('private chat did not follow the current connection')
      }

      const old = spawnLogged('go', ['run', './cmd/chatfixture', '-addr', `127.0.0.1:${oldPort}`], { GOTOOLCHAIN: 'local' }, sfuDir, 'old')
      children.push(old)
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('old protocol fixture did not listen')), 30000)
        const note = (chunk) => {
          if (String(chunk).includes('listening')) {
            clearTimeout(timer)
            resolve()
          }
        }
        old.stdout.on('data', note)
        old.stderr.on('data', note)
      })
      const oldPage = await browser.newPage()
      const oldFrames = await listen(oldPage)
      const oldQuery = new URLSearchParams({
        pid: '11',
        name: '甲',
        room,
        ticket: 'old-protocol',
        sfu: `ws://127.0.0.1:${oldPort}/ws`,
        members: '12:乙'
      })
      await oldPage.goto(`http://127.0.0.1:${webPort}/chat-harness.html?${oldQuery}`, { waitUntil: 'domcontentloaded' })
      await oldPage.waitForSelector('[data-ready="1"]', { timeout: 10000 })
      step('old-protocol')
      await press(oldPage, '[data-testid=chat-open]')
      await press(oldPage, '[data-testid=chat-member-12]')
      await fill(oldPage, '私聊降级')
      await press(oldPage, '[data-testid=chat-send]')
      const blocked = await oldPage.$eval('[data-testid=chat-unsupported]', (el) => el.textContent)
      if (!blocked.includes('不会改为群发')) throw new Error('old server did not keep private chat unavailable')
      if (oldFrames.sent.some((frame) => frame.includes('私聊降级'))) {
        throw new Error('private text was sent to an old server')
      }
      await oldPage.evaluate(() => {
        window.__flowChat.client.chatVersion = 1
        window.__flowChat.client.sendChat({
          v: 1,
          scope: 'direct',
          recipientParticipantId: 12,
          clientMessageId: 'old-server-msg-1',
          text: '不要改群发',
          legacy: false
        })
      })
      await oldPage.waitForFunction(() => document.body.innerText.includes('不会改为群发'), { timeout: 8000 })
      const downgraded = oldFrames.sent.filter((frame) => frame.includes('不要改群发') && frame.includes('broadcast'))
      if (downgraded.length !== 0) throw new Error('private chat fell back to a room broadcast')

      console.log('BROWSER_CHAT_OK')
      console.log(JSON.stringify({
        public: true,
        privateIsolated: true,
        unreadCount: badge,
        dedupFrames: dedupFrames.length,
        recipientLeft: true,
        currentConnection: true,
        oldProtocol: true
      }))
    } finally {
      await Promise.race([
        browser.close(),
        new Promise((resolve) => setTimeout(resolve, 3000))
      ])
    }
  } finally {
    stop()
  }
}

function waitFor(url) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(url)
        if (res.ok) return resolve()
      } catch (_) {}
      if (Date.now() - started > 30000) return reject(new Error('did not start ' + url))
      setTimeout(tick, 200)
    }
    tick()
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
