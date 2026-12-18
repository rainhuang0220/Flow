const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const puppeteer = require('../e2e/node_modules/puppeteer-core')

const base = new URL(process.env.FLOW_INTEGRATION_URL || 'http://127.0.0.1:5186')
assert.equal(base.hostname, '127.0.0.1', 'a separate local Spring/MySQL/SFU stack is required')
const password = 'FlowIntegration!23'
const roomPassword = '4319'
const testId = randomBytes(4).toString('hex')
const selector = id => `[data-testid="${id}"]`

async function api(path, { token, data, post = false } = {}) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const response = await fetch(new URL('/api' + path, base), {
    method: post || data ? 'POST' : 'GET',
    headers,
    body: data && JSON.stringify(data)
  })
  const reply = await response.json()
  assert.equal(reply.code, 200, `${path}: ${response.status} ${reply.message}`)
  return reply.data
}

async function account(name) {
  const username = `f_${testId}_${name.toLowerCase()}`
  await api('/auth/register', { data: { username, password, displayName: name } })
  return api('/auth/login', { data: { username, password } })
}

async function befriend(left, right) {
  const pending = await api('/friends/requests', { token: left.token, data: { username: right.username } })
  await api(`/friends/requests/${pending.friendshipId}/accept`, { token: right.token, post: true })
}

async function browserPage(browser, identity) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  await page.evaluateOnNewDocument((login) => {
    for (const key of ['token', 'userId', 'username', 'displayName', 'role']) {
      localStorage.setItem(key, login[key])
    }
    const createURL = URL.createObjectURL
    URL.createObjectURL = function (blob) {
      if (blob instanceof Blob && blob.type === 'application/json') {
        blob.text().then(text => { window.testDiagnosticExport = JSON.parse(text) })
      }
      return createURL.call(this, blob)
    }
  }, identity)
  page.on('pageerror', error => console.error('PAGE', error.message))
  const frames = []
  const cdp = await page.createCDPSession()
  await cdp.send('Network.enable')
  cdp.on('Network.webSocketFrameReceived', ({ response }) => frames.push(response.payloadData))
  return { page, frames }
}

async function usePassword(page, value) {
  const gate = '.gate-card'
  await page.waitForSelector(gate, { visible: true })
  const input = await page.waitForSelector(gate + ' input')
  await input.evaluate(el => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })) })
  await input.type(value)
  await input.press('Enter')
}

async function waitJoined(page) {
  await page.waitForFunction(() => window.__sfu?.pc?.connectionState === 'connected')
  return page.evaluate(() => window.__sfu.localPeerId)
}

async function findDirectMember(page, name) {
  const member = await page.waitForFunction(name => Array.from(
    document.querySelectorAll('[data-testid^="chat-member-"]')
  ).find(el => el.textContent.includes(name)), {}, name)
  const button = member.asElement()
  await button.click()
  await member.dispose()
}

async function writeChat(page, text) {
  await page.bringToFront()
  const draft = await page.waitForSelector('.drawer.open ' + selector('chat-draft'), { visible: true })
  await draft.type(text)
  await page.waitForSelector('.drawer.open ' + selector('chat-send') + ':enabled', { visible: true })
  await draft.press('Enter')
}

async function openChat(page) {
  await page.bringToFront()
  await page.waitForSelector(selector('chat-btn'), { visible: true })
  await page.click(selector('chat-btn'))
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-testid="chat-draft"]')
    if (!input) return false
    const rect = input.getBoundingClientRect()
    return rect.height > 0 && document.elementFromPoint(rect.x + 6, rect.y + 6) === input
  })
}

function waitForChat(page, text, scope) {
  return page.waitForFunction((text, scope) => Array.from(document.querySelectorAll('[data-testid="chat-line"]'))
    .some(el => el.dataset.scope === scope && el.textContent.includes(text)), {}, text, scope)
}

async function main() {
  const [host, guest, observer] = await Promise.all(['Host', 'Guest', 'Observer'].map(account))
  await befriend(host, guest)
  await befriend(host, observer)
  const room = await api('/meeting/create', {
    token: host.token,
    data: { roomName: '集成验收', password: roomPassword, mode: 'open' }
  })
  const path = '/meeting/' + room.roomId
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--mute-audio']
  })
  try {
    const a = await browserPage(browser, host)
    const b = await browserPage(browser, guest)
    const c = await browserPage(browser, observer)
    await a.page.setViewport({ width: 1440, height: 900 })
    await b.page.setViewport({ width: 375, height: 812 })
    await c.page.setViewport({ width: 768, height: 1024 })
    await a.page.goto(new URL(path + '?audioDiag=1', base).href)
    await waitJoined(a.page)

    for (const [recipient, location] of [[b, '/'], [c, '/history']]) {
      const listening = recipient.page.waitForResponse(res => new URL(res.url()).pathname === '/api/inbox/events' && res.status() === 200)
      await recipient.page.goto(new URL(location, base).href)
      await listening
      assert.equal(await recipient.page.$(selector('meeting-invites')), null)
      await recipient.page.evaluate(() => { window.testInboxLoaded = true })
    }
    await a.page.bringToFront()
    await a.page.click(selector('invite-btn'))
    assert.ok(await a.page.$('button.ir-copy'), 'the copy-link entry is still available')
    await a.page.waitForSelector(selector('invite-composer'), { visible: true, timeout: 5000 })
    // The composer mounts before the async friend list and search input.
    const search = await a.page.waitForSelector('[aria-label="搜索好友"]', { visible: true })
    await search.focus()
    const micCapture = await a.page.evaluate(() => {
      const devices = navigator.mediaDevices
      const getUserMedia = devices.getUserMedia.bind(devices)
      window.testMicCalls = 0
      devices.getUserMedia = (...args) => {
        window.testMicCalls += 1
        return getUserMedia(...args)
      }
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }))
      return window.testMicCalls
    })
    assert.equal(micCapture, 0, 'the invite selector must not activate the mic shortcut')
    for (const [recipient, client] of [[guest, b], [observer, c]]) {
      if (recipient === observer) await a.page.click(selector('invite-btn'))
      await a.page.waitForSelector(selector('invite-person-' + recipient.username))
      assert.equal(await a.page.$$eval('.invite-dialog input:checked', rows => rows.length), 0)
      await a.page.click(selector('invite-person-' + recipient.username))
      const sent = a.page.waitForResponse(res => new URL(res.url()).pathname === '/api/invitations' &&
        res.request().method() === 'POST')
      await a.page.click(selector('invite-send'))
      const response = await (await sent).json()
      assert.equal(response.code, 200)
      assert.equal(response.data.inviteeUsername, recipient.username)
      await a.page.waitForSelector('.invite-dialog', { hidden: true, timeout: 3000 })
      await a.page.waitForFunction(() => document.querySelector('.fb-toast.success')?.textContent.includes('已邀请 1 位好友'))
      await client.page.waitForSelector(selector('inbox-accept'), { visible: true, timeout: 2500 })
      assert.equal(await client.page.evaluate(() => window.testInboxLoaded), true)
      assert.match(await client.page.$eval(selector('meeting-invites'), el => el.innerText), /Host.*邀请你加入/)
    }

    for (const recipient of [b, c]) {
      await recipient.page.bringToFront()
      await recipient.page.waitForSelector(selector('inbox-accept'), { visible: true })
      await recipient.page.click(selector('inbox-accept'))
      await recipient.page.waitForSelector(selector('invite-enter'), { visible: true })
      await recipient.page.click(selector('invite-enter'))
      await usePassword(recipient.page, 'invalid')
      await recipient.page.waitForFunction(() => document.querySelector('.gate-card')?.textContent.includes('会议密码错误'))
      await usePassword(recipient.page, roomPassword)
      await waitJoined(recipient.page)
    }
    console.log('PASS: meeting invitations to two friends, inbox, and room password check')

    for (const member of [b, c, a]) await openChat(member.page)
    await a.page.click('[data-emoji="👍"]')
    const group = `Group ${testId}`
    await writeChat(a.page, group)
    for (const member of [a, b, c]) await waitForChat(member.page, '👍' + group, 'room')

    await b.page.bringToFront()
    await b.page.keyboard.press('Escape')
    await b.page.waitForFunction(() => !document.querySelector('.drawer.open'))
    await a.page.bringToFront()
    await findDirectMember(a.page, guest.displayName)
    const privateText = `Private ${testId}`
    await writeChat(a.page, privateText)
    await a.page.waitForSelector('[data-status="received"][data-scope="direct"]')
    await b.page.waitForSelector('[data-testid="chat-btn"] [data-testid="chat-unread"]')
    await openChat(b.page)
    await findDirectMember(b.page, host.displayName)
    await waitForChat(b.page, privateText, 'direct')
    assert.ok(b.frames.some(frame => frame.includes(privateText)), 'recipient received the private frame')
    assert.ok(!c.frames.some(frame => frame.includes(privateText)), 'observer received no private frame')
    console.log('PASS: public emoji, private body delivered only to recipient, receipt and unread')

    const oldPeer = await waitJoined(b.page)
    await b.page.evaluate(() => window.__sfu.ws.close(4001, 'local reconnect check'))
    await b.page.waitForFunction(old => window.__sfu?.localPeerId !== old &&
      window.__sfu?.pc?.connectionState === 'connected', { timeout: 20000 }, oldPeer)
    await waitForChat(b.page, privateText, 'direct')
    await b.page.keyboard.press('Escape')
    await b.page.waitForFunction(() => !document.querySelector('.drawer.open'))
    await a.page.bringToFront()
    const beforeLeave = `Before leaving ${testId}`
    await writeChat(a.page, beforeLeave)
    await b.page.waitForSelector('[data-testid="chat-btn"] [data-testid="chat-unread"]')
    console.log('PASS: chat state survives an actual signaling reconnect')

    await a.page.bringToFront()
    await a.page.keyboard.press('Escape')
    await a.page.click('button[aria-label="麦克风"]')
    await a.page.waitForFunction(() => window.__sfu?.captureTrack()?.readyState === 'live')
    await a.page.waitForSelector('button[aria-label="麦克风"][aria-pressed="true"]')
    await a.page.click(selector('settings-btn'))
    const exportButton = await a.page.waitForSelector('.drawer.open ' + selector('audio-diagnostics-export'), { visible: true })
    await exportButton.evaluate(button => button.scrollIntoView({ block: 'center' }))
    await a.page.waitForFunction(button => {
      const rect = button.getBoundingClientRect()
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button
    }, {}, exportButton)
    await exportButton.click()
    await a.page.waitForFunction(() => window.testDiagnosticExport?.enabled === true)
    const report = await a.page.evaluate(() => window.testDiagnosticExport)
    assert.equal(report.rawRecording, false)
    if (process.env.FLOW_EXPECT_BUILD) assert.equal(report.build, process.env.FLOW_EXPECT_BUILD)
    assert.equal(report.taps.local.role, 'local-capture')
    assert.ok(!('deviceId' in report.taps.local) && !('label' in report.taps.local))
    await a.page.keyboard.press('Escape')
    await a.page.click('.leave-btn:not(.danger)')
    const confirmLeave = await a.page.waitForSelector('[role="alertdialog"][aria-label="离开会议"] button.primary', { visible: true })
    await confirmLeave.click()
    await a.page.waitForFunction(() => location.pathname === '/')

    await openChat(b.page)
    await b.page.waitForFunction(name => Array.from(document.querySelectorAll('[data-testid^="chat-member-"]'))
      .some(button => button.textContent.includes(name) && button.textContent.includes('已离开')), {}, host.displayName)
    await findDirectMember(b.page, host.displayName)
    await waitForChat(b.page, beforeLeave, 'direct')

    await c.page.bringToFront()
    await c.page.keyboard.press('Escape')
    await c.page.click(selector('settings-btn'))
    assert.equal(await c.page.$(selector('audio-diagnostics-export')), null)
    console.log('PASS: diagnostic export is opt-in and contains no recording')
    console.log('PASS: unread private chat stays accessible after the sender leaves')
  } finally {
    await browser.close()
  }
}

module.exports = { account, api, base, befriend, browserPage, selector, waitJoined }
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1 })
