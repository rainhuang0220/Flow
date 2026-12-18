// Run against an isolated loopback Spring, MySQL, SFU and Vite stack using FLOW_INTEGRATION_URL.
const assert = require('node:assert/strict')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const { account, api, base, befriend, browserPage, selector, waitJoined } = require('./meeting-integration.cjs')

async function click(page, sel) {
  await page.bringToFront()
  const target = await page.waitForSelector(sel, { visible: true })
  await target.click()
}
async function shot(page, name) {
  if (process.env.FLOW_SHOTS) await page.screenshot({ path: process.env.FLOW_SHOTS + '/' + name + '.png' })
}
async function board(page) {
  await waitJoined(page)
  await click(page, selector('board-btn'))
  await page.waitForFunction(() => document.querySelector('.whiteboard .hint')?.innerText.includes('参会者'))
  return (await page.$('.whiteboard .paper')).boundingBox()
}

async function main() {
  const [host, guest] = await Promise.all(['Host', 'Guest'].map(account))
  await befriend(host, guest)
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--mute-audio']
  })
  const errors = []
  try {
    const { page: a } = await browserPage(browser, host)
    const { page: b } = await browserPage(browser, guest)
    for (const page of [a,b]) {
      page.on('pageerror', err => errors.push(err.message))
      page.setDefaultTimeout(15000)
    }
    await a.setViewport({ width: 1280, height: 830 })
    await b.setViewport({ width: 375, height: 812 })
    await a.goto(base.href)
    await click(a, selector('create-meeting'))
    await click(a, selector('schedule-meeting'))
    await a.setViewport({ width: 320, height: 568 })
    await click(a, '.pick-friends')
    await click(a, selector('invite-person-' + guest.username))
    await shot(a, 'schedule-mobile')
    assert.ok(await a.evaluate(() => {
      const person = document.querySelector('.picker .person').getBoundingClientRect()
      const footer = document.querySelector('.create-actions').getBoundingClientRect()
      return person.bottom <= footer.top + 1 && footer.bottom <= window.innerHeight
    }), 'the submit actions should not cover friend selection')
    assert.ok(await a.$eval('.create-card', el => el.scrollWidth <= el.clientWidth + 1))
    await a.setViewport({ width: 1280, height: 830 })
    await shot(a, 'schedule')
    const created = a.waitForResponse(r => r.url().endsWith('/api/meeting/create'))
    await click(a, '.create-actions button[type=submit]')
    const room = (await (await created).json()).data
    assert.equal(room.status, 2)
    assert.ok(room.scheduledAt > Date.now())
    await a.waitForSelector(selector('schedule-details'))
    assert.equal(await a.$('.dock'), null)
    await b.goto(base.href)
    await click(b, selector('inbox-accept'))
    await b.waitForSelector('.recent-status.scheduled')
    await click(b, selector('invite-enter'))
    await b.waitForSelector(selector('schedule-details'))
    assert.equal(await b.$(selector('invite-btn')), null)
    assert.equal(await b.$('.dock'), null)
    await shot(b, 'guest')
    const spareTab = await b.browserContext().newPage()
    await spareTab.bringToFront()
    await b.waitForFunction(() => document.hidden, { polling: 100 })
    await click(a, selector('invite-btn'))
    await a.waitForSelector(selector('invite-person-' + guest.username))
    await click(a, '.invite-x')
    await click(a, '.booking-links button:last-child')
    await click(a, '.fb-btn.danger')
    await a.waitForSelector('.recent-row.dead')
    assert.equal((await api('/meeting/room/' + room.roomId, { token: host.token })).status, 0)
    await b.bringToFront()
    await b.waitForSelector(selector('create-meeting'), { timeout: 5000 })
    await b.waitForFunction(() => document.body.innerText.includes('预定已取消'))
    await spareTab.close()
    console.log('PASS scheduled meeting, friend selection, acceptance, list, early waiting and cancellation')

    const due = await api('/meeting/create', { token: host.token, data: {
      roomName: '设计周会', scheduledAt: Date.now() + 4000
    } })
    const meeting = new URL('/meeting/' + due.roomId, base).href
    await a.goto(meeting)
    await a.waitForSelector(selector('schedule-details'))
    await click(a, selector('join-scheduled'))
    const rect = await board(a)
    assert.ok(rect.width > 550 && rect.height > 330)
    assert.equal(await a.$('[aria-label="字号"]'), null)
    await a.mouse.move(rect.x + rect.width * .17, rect.y + rect.height * .37)
    await a.mouse.down()
    for (let t = 0; t < 65; t++) {
      await a.mouse.move(rect.x + rect.width * (.17 + t / 150), rect.y + rect.height * (.37 + Math.sin(t / 6) / 18))
    }
    await a.mouse.up()
    await a.waitForSelector('.paper polyline')
    await click(a, '[aria-label="插入文字"]')
    await a.select('[aria-label="字号"]', '48')
    await click(a, '[aria-label="文字颜色 绿色"]')
    await a.mouse.click(rect.x + rect.width * .18, rect.y + rect.height * .18)
    await a.type('.editor textarea', '设计思路')
    await click(a, '.editor .primary')
    await a.waitForSelector('.paper text[data-id]')
    await shot(a, 'board')
    await b.goto(meeting)
    const mobile = await board(b)
    assert.ok(mobile.width > 320)
    await b.waitForSelector('.paper polyline')
    const text = '.paper text[data-id]'
    assert.deepEqual(await b.$eval(text, el => [el.textContent.trim(), el.getAttribute('font-size'), el.getAttribute('fill')]), ['设计思路', '48', '#078253'])
    await shot(b, 'mobile')
    console.log('PASS due-time admission, shared pen, text size and color, late join on mobile')
    await click(a, text + ' tspan')
    await a.select('[aria-label="字号"]', '64')
    await click(a, '[aria-label="文字颜色 红色"]')
    await click(a, '.editor .primary')
    await b.waitForSelector('.paper text[font-size="64"][fill="#dc3545"]')
    await click(b, '[aria-label="画笔"]')
    await b.mouse.click(mobile.x + 80, mobile.y + 60)
    await a.waitForSelector('.paper > circle')
    await click(b, '[aria-label="撤销我的上一笔"]')
    await a.waitForSelector('.paper > circle', { hidden: true })
    const oldPeer = await waitJoined(b)
    await b.evaluate(() => window.__sfu.ws.close(4001, 'local whiteboard reconnect check'))
    await b.waitForFunction(old => window.__sfu?.localPeerId !== old &&
      window.__sfu?.pc?.connectionState === 'connected', { timeout: 20000 }, oldPeer)
    await b.waitForFunction(() => document.querySelector('.whiteboard .hint')?.innerText.includes('参会者'))
    assert.equal(await b.$$eval('.paper polyline', lines => lines.length), 1)
    assert.ok(await b.$('.paper text[font-size="64"]'))
    await click(b, '[aria-label="收起白板"]')
    await board(b)
    await b.waitForSelector(text)
    await click(a, '[aria-label="画笔"]')
    await a.mouse.move(rect.x + 60, rect.y + 320)
    await a.mouse.down()
    await a.mouse.move(rect.x + 440, rect.y + 385, { steps: 24 })
    await b.waitForSelector('.paper polyline.preview', { timeout: 4000 })
    await a.mouse.up()
    await b.waitForFunction(() => !document.querySelector('.paper .preview') && document.querySelectorAll('.paper polyline').length === 2)
    console.log('PASS reconnect restores edits, remote live stroke replaced by a single final line')
    await click(a, '[aria-label="清空白板"]')
    await click(a, '.fb-btn.danger')
    await b.waitForSelector(text, { hidden: true })
    assert.equal(await b.$('.paper polyline'), null)
    console.log('PASS edits, two-way drawing, undo, reopening and clearing')

    await click(a, '.leave-btn.danger')
    await click(a, '.fb-btn.danger')
    await click(a, selector('open-friends'))
    await click(a, '[data-testid=friends-start-meeting]:enabled')
    await click(a, '.pick-row input')
    await click(a, '.friend-footer button:enabled')
    await click(a, selector('schedule-meeting'))
    await a.waitForSelector(selector('scheduled-at'))
    assert.match(await a.$eval('.create-card', el => el.innerText), /将邀请 1 位好友/)
    await click(a, '.when button:first-child')
    const instant = a.waitForResponse(r => r.url().endsWith('/api/meeting/create'))
    const invited = a.waitForResponse(r => r.url().endsWith('/api/invitations'))
    await click(a, '.create-actions button[type=submit]')
    const result = (await (await instant).json()).data
    assert.equal(result.status, 1)
    assert.equal(result.scheduledAt, null)
    assert.equal((await (await invited).json()).data.inviteeUsername, guest.username)
    await a.waitForSelector(selector('board-btn'))
    await waitJoined(a)
    assert.deepEqual(errors, [])
    console.log('PASS friends-first picker, switching back to immediate, invitation and room join')
  } catch (e) {
    for (const [i,p] of (await browser.pages()).entries()) {
      await shot(p, 'failure-' + i)
      console.error(await p.evaluate(() => document.body.innerText.slice(0, 480)))
    }
    throw e
  } finally {
    await browser.close()
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
