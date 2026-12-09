const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const puppeteer = require('../e2e/node_modules/puppeteer-core')

const port = Number(process.env.FLOW_HOME_PORT || 5174)
const base = 'http://127.0.0.1:' + port
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function boxOf(page, selector) {
  const handle = await page.$(selector)
  assert(handle, 'missing ' + selector)
  return handle.boundingBox()
}

async function inView(page, selector) {
  const box = await boxOf(page, selector)
  const vp = page.viewport()
  assert(box && box.width >= 16 && box.height >= 12, 'too small ' + selector)
  assert(box.y >= -1 && box.y + box.height <= vp.height + 1, selector + ' starts outside the viewport')
}

async function reachable(page, selector) {
  const handle = await page.$(selector)
  assert(handle, 'missing ' + selector)
  await handle.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
  const box = await handle.boundingBox()
  const vp = page.viewport()
  assert(box && box.width >= 16 && box.height >= 12, 'too small ' + selector)
  assert(box.y >= -1 && box.y + Math.min(box.height, 44) <= vp.height + 1, selector + ' outside viewport')
  const blocked = await page.evaluate(sel => {
    const el = document.querySelector(sel)
    const r = el.getBoundingClientRect()
    const x = Math.min(window.innerWidth - 2, Math.max(2, r.left + r.width / 2))
    const y = Math.min(window.innerHeight - 2, Math.max(2, r.top + Math.min(r.height / 2, 20)))
    const top = document.elementFromPoint(x, y)
    return !(top === el || el.contains(top))
  }, selector)
  assert.equal(blocked, false, selector + ' covered')
}

async function main() {
  const vite = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: __dirname + '/../..', stdio: ['ignore', 'pipe', 'pipe'], detached: true
  })
  let viteLog = ''
  vite.stdout.on('data', chunk => { viteLog += chunk })
  vite.stderr.on('data', chunk => { viteLog += chunk })
  let browser
  try {
    let ready = false
    for (let i = 0; i < 100; i++) {
      try { ready = (await fetch(base)).ok } catch {}
      if (ready) break
      await delay(200)
    }
    assert(ready, 'Vite failed to start\n' + viteLog.slice(-2000))
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true, args: ['--no-sandbox']
    })
    const page = await browser.newPage()
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('token', 'fixture')
      localStorage.setItem('username', 'rain')
      localStorage.setItem('userId', '42')
      localStorage.setItem('role', 'USER')
    })
    let count = 0
    let mineSize = '8'
    await page.setRequestInterception(true)
    page.on('request', req => {
      const path = new URL(req.url()).pathname
      if (path === '/api/meeting/mine') {
        const size = new URL(req.url()).searchParams.get('size')
        assert.equal(size, mineSize, 'unexpected history page size')
        const items = Array.from({ length: count }, (_, i) => ({
          roomId: String(100000000 + i), roomName: '会议记录 ' + (i + 1),
          status: i === 0 ? 1 : 0
        }))
        return req.respond({ contentType: 'application/json', body: JSON.stringify({ code: 200, data: { items, total: count } }) })
      }
      if (path === '/sfu/health') return req.respond({ contentType: 'application/json', body: '{"rooms":1,"peers":1}' })
      if (path.startsWith('/api/')) return req.respond({ contentType: 'application/json', body: '{"code":200,"data":{}}' })
      return req.continue()
    })
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(base)
    await page.waitForSelector('[data-testid="flow-pocket"]')
    await page.waitForFunction(() => /^\d{4}\.\d{2}\.\d{2} · \d{2}:\d{2} ·/.test(document.querySelector('.clock-ink')?.dataset.time))
    assert.equal(await page.$eval('.clock-fallback', el => getComputedStyle(el).visibility), 'hidden')
    assert.equal(await page.$$('.clock-ink').then(nodes => nodes.length), 1)
    const ring = await page.$eval('.clock-ink', canvas => {
      const {data} = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      const mid = (canvas.height / 2 * canvas.width + canvas.width / 2) * 4
      return { center: data[mid + 3], painted: data.filter((v,i)=>i%4===3&&v>128).length }
    })
    assert.equal(ring.center, 0, 'clock should have a real open center')
    assert(ring.painted > 25000 && ring.painted < 160000, 'clock should paint a substantial typographic ring')
    assert.equal(await page.$eval('.clock-ink', el => getComputedStyle(el).animationName), 'none')
    await page.screenshot({ path: '/tmp/flow-clock-v4.png' })
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }])
    assert.equal(await page.$eval('.clock-ink', el => getComputedStyle(el).animationDuration), '100s')
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    // Import the previous schema into a separate, account-scoped space.
    await page.evaluate(() => {
      localStorage.setItem('flow.pocket.42', JSON.stringify({ notes: 'Meeting note', tasks: [{text:'Follow up',done:true}], links:[{text:'https://example.com/document'}] }))
      localStorage.setItem('flow.pocket.7.space.v1', JSON.stringify([{id:'other',text:'Private other account',tone:0,x:0,y:16}]))
    })
    await page.reload()
    await page.waitForSelector('[data-testid="flow-pocket"]')
    await page.click('[data-testid="flow-pocket"]')
    await page.waitForSelector('dialog[open]')
    assert.deepEqual(await page.$$eval('.note textarea', els => els.map(el=>el.value)), ['Meeting note','✓ Follow up','https://example.com/document'])
    assert.equal(await page.$eval('.note a', el => el.href), 'https://example.com/document')
    await page.click('[data-testid="pocket-add"]')
    await page.waitForFunction(() => document.querySelectorAll('.note').length === 4)
    await page.type('.note:last-child textarea', 'New idea')
    const grip = await page.$('.note:last-child .grip')
    const box = await grip.boundingBox()
    const before = await page.$eval('.note:last-child', el => el.getBoundingClientRect().left)
    await page.mouse.move(box.x+box.width/2, box.y+box.height/2)
    await page.mouse.down()
    await page.mouse.move(box.x+box.width/2+45, box.y+box.height/2+8, {steps:5})
    await page.mouse.up()
    assert(await page.$eval('.note:last-child', el => el.getBoundingClientRect().left) > before + 30)
    await page.click('.note:last-child .remove')
    assert.equal(await page.$$('.note').then(nodes=>nodes.length), 3)
    await page.click('.undo')
    assert.equal(await page.$$('.note').then(nodes=>nodes.length), 4)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('dialog[open]'))
    await page.reload()
    await page.waitForSelector('[data-testid="flow-pocket"]')
    await page.click('[data-testid="flow-pocket"]')
    assert.deepEqual(await page.$$eval('.note textarea', els=>els.map(el=>el.value)), ['Meeting note','✓ Follow up','https://example.com/document','New idea'])
    assert(await page.$eval('.note:last-child', el => Number(el.style.getPropertyValue('--x'))) > 0)
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('flow.pocket.42')).notes), 'Meeting note')
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('flow.pocket.7.space.v1'))[0].text), 'Private other account')
    await page.screenshot({ path: '/tmp/flow-space-v3.png' })
    await page.setViewport({ width: 375, height: 812 })
    assert.equal(await page.$eval('.clock-fallback', el => getComputedStyle(el).visibility), 'visible')
    assert(await page.$eval('dialog', el => el.scrollWidth <= el.clientWidth+1))
    await page.screenshot({ path: '/tmp/flow-space-mobile-v3.png' })
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('dialog[open]'))
    await page.evaluate(() => { for(const key of ['flow.pocket.42','flow.pocket.42.space.v1','flow.pocket.7.space.v1']) localStorage.removeItem(key) })
    console.log('PASS: timestamp glyph, note import, free board placement, undo, persistence, account isolation and mobile layout')
    for (const [width, height] of [[1440,900],[1280,720],[1024,768],[768,1024],[375,812],[320,568]]) {
      await page.setViewport({ width, height })
      let documentHeight
      for (count of [0,8,50,100]) {
        await page.goto(base)
        await page.waitForSelector('[data-testid="service-status"]')
        if (count) await page.waitForFunction(n => document.querySelectorAll('.recent-row').length === n, {}, count)
        if (count) {
          const list = await page.$('[data-testid="recent-list"]')
          const box = await list.boundingBox()
          await list.evaluate(el => el.scrollIntoView({ block: 'nearest' }))
          await list.hover()
          const pageY = await page.evaluate(() => scrollY)
          await page.mouse.wheel({ deltaY: 240 })
          if (count >= 50 || width >= 1024) {
            await page.waitForFunction(() => document.querySelector('.recent-list').scrollTop > 0)
            assert.equal(await page.evaluate(() => scrollY), pageY, 'wheel escaped list')
            await page.evaluate(() => {
              const el = document.querySelector('.recent-list')
              el.scrollTop = Math.min(180, el.scrollHeight - el.clientHeight)
            })
            const mid = await page.evaluate(() => document.querySelector('.recent-list').scrollTop)
            assert(mid > 20, 'list did not scroll downward')
            await page.mouse.wheel({ deltaY: -400 })
            await page.waitForFunction(start => document.querySelector('.recent-list').scrollTop < start, {}, mid)
            assert.equal(await page.evaluate(() => scrollY), pageY, 'reverse wheel escaped list')
          }
          if (width >= 1024) assert(box.height <= 242, 'history too tall')
          if (count >= 50) {
            const overflow = await page.evaluate(() => {
              const el = document.querySelector('.recent-list')
              return el.scrollHeight > el.clientHeight + 1
            })
            assert(overflow, 'history does not scroll inside the list')
          }
        }
        const metrics = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }))
        assert(metrics.width <= width, 'horizontal overflow ' + width)
        if (width >= 1024 || height >= 700) assert(metrics.height <= height, 'page overflow ' + width + 'x' + height + ' ' + JSON.stringify(metrics))
        if (count === 8) documentHeight = metrics.height
        if (count >= 50) assert.equal(metrics.height, documentHeight, 'page grew with history')
        const see = height >= 700 ? inView : reachable
        await see(page, '[data-testid="create-meeting"]')
        await see(page, '.panel button[type="submit"]')
        if (count) {
          await see(page, '.recent-more')
          if (width <= 900) {
            const tap = await page.$eval('.recent-more', el => el.getBoundingClientRect().height)
            assert(tap >= 44, 'view-all tap target ' + tap)
          }
        }
        console.log(width+'x'+height, count, metrics)
        if (width === 1440 && count === 100) {
          await page.evaluate(() => document.querySelector('.recent-list').scrollTop = 0)
          await page.screenshot({ path: '/tmp/flow-ui-shots/home-history-1440.png' })
        }
      }
    }
    await page.setViewport({ width: 375, height: 420 })
    count = 8
    await page.goto(base)
    await page.waitForSelector('.recent-row')
    await reachable(page, '[data-testid="create-meeting"]')
    await reachable(page, '.panel button[type="submit"]')
    await reachable(page, '.recent-more')
    console.log('PASS: 375x420 keyboard-sized viewport can reach create, join, and history')

    await page.setViewport({ width: 375, height: 812 })
    await page.goto(base)
    await page.waitForSelector('.recent-row')
    await page.evaluate(() => { document.body.style.zoom = '1.5' })
    await reachable(page, '[data-testid="create-meeting"]')
    await reachable(page, '.panel button[type="submit"]')
    await reachable(page, '.recent-more')
    console.log('PASS: 150% zoom keeps create, join, and history reachable')

    await page.setViewport({ width: 375, height: 812 })
    await page.evaluate(() => { document.body.style.zoom = '1' })
    mineSize = '8'
    await page.goto(base)
    await page.waitForSelector('[data-testid="view-all-meetings"]')
    mineSize = '10'
    await page.click('[data-testid="view-all-meetings"]')
    await page.waitForFunction(() => location.pathname === '/history')
    await page.waitForSelector('h1')
    assert.match(await page.$eval('h1', el => el.textContent), /我的会议/)
    mineSize = '8'
    console.log('PASS: view all opens the independent history page')

    await page.setViewport({width:1440,height:900})
    await page.goto(base)
    const input = await page.waitForSelector('[data-testid="room-id-input"]')
    await input.type('1234567890')
    await page.waitForSelector('[data-testid="room-id-error"]')
    assert.match(await page.$eval('[data-testid="room-id-error"]', el => el.textContent), /不会被当成另一个会议/)
    await page.click('[data-testid="create-meeting"]')
    await page.waitForSelector('[role="dialog"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', {hidden:true})
    console.log('PASS: home history scroll, responsive layout, room ID validation and create dialog')
  } finally {
    if (browser) await browser.close()
    try { process.kill(-vite.pid, 'SIGTERM') } catch {}
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
