const assert = require('node:assert/strict')
const { mkdirSync } = require('node:fs')
const { join, dirname } = require('node:path')
const screenshot = (name) => {
  const target = join(process.env.FLOW_UI_SHOTS || '/tmp', name)
  mkdirSync(dirname(target), { recursive:true })
  return target
}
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
  const { createServer } = await import('vite')
  const vite = await createServer({
    root: join(__dirname, '../..'), server: { port, strictPort: true, host: '127.0.0.1' }
  })
  let browser
  try {
    await vite.listen()
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true, args: ['--no-sandbox']
    })
    const install = '[data-testid="install-dialog"][open]'
    const dotButton = '[data-testid="flow-install"]'
    const visitor = await browser.newPage()
    await visitor.setRequestInterception(true)
    visitor.on('request', req => new URL(req.url()).pathname === '/sfu/health'
      ? req.respond({ contentType: 'application/json', body: '{}' }) : req.continue())
    await visitor.goto(base)
    await visitor.waitForSelector(dotButton)
    assert.equal(await visitor.$('[data-testid="flow-pocket"]'), null)
    await visitor.click(dotButton)
    await visitor.waitForSelector(install)
    assert.deepEqual(await visitor.$$eval(install + ' h3', nodes => nodes.map(node => node.textContent)), ['macOS', 'Windows', 'Android'])
    await visitor.keyboard.press('Escape')
    await visitor.waitForFunction(sel => document.activeElement.matches(sel), {}, dotButton)
    await visitor.keyboard.press('Enter')
    await visitor.waitForSelector(install)
    await visitor.mouse.click(5, 5)
    await visitor.waitForSelector(install, { hidden: true })
    await visitor.close()
    console.log('PASS: signed-out installer, Escape, focus return, keyboard and outside click')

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
    await page.waitForSelector('[data-testid="flow-install"]')
    await page.waitForFunction(() => /^\d{4}\.\d{2}\.\d{2} · \d{2}:\d{2} ·/.test(document.querySelector('.clock-ink')?.dataset.time))
    assert.equal(await page.$eval('.clock-fallback', el => getComputedStyle(el).visibility), 'hidden')
    assert.equal(await page.$$('.clock-ink').then(nodes => nodes.length), 1)
    const clock = await page.$eval('.clock-ink', svg => {
      const text = svg.querySelector('text')
      const track = svg.querySelector('defs path')
      return { label: text.textContent.trim(), orbitLength: track.getTotalLength(), animation: getComputedStyle(text).animationName }
    })
    assert.equal(clock.label, await page.$eval('.clock-ink', svg => svg.dataset.time))
    assert(clock.orbitLength > 240, 'date and time share the circular track')
    assert.equal(clock.animation, 'none')
    await page.screenshot({ path: screenshot('flow-v5-home.png') })
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }])
    assert.equal(await page.$eval('.clock-orbit', el => getComputedStyle(el).animationDuration), '100s')
    const dot = await page.$eval('.dot-core', el => {
      const rect = el.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    await page.mouse.click(dot.x, dot.y)
    await page.waitForSelector(install)
    assert.equal(await page.$('dialog.pocket[open]'), null)
    await page.keyboard.press('Escape')
    await page.waitForSelector(install, { hidden: true })
    await page.mouse.move(dot.x, dot.y)
    await page.mouse.down()
    await page.mouse.move(dot.x + 18, dot.y, { steps: 3 })
    await delay(480)
    await page.mouse.up()
    assert.equal(await page.$('dialog[open]'), null, 'drag should cancel the press')
    await page.mouse.move(dot.x, dot.y)
    await page.mouse.down()
    const arcade = '[data-testid="flow-arcade"]'
    await page.waitForSelector(arcade + '[open]')
    const entering = await page.$eval(arcade, el => {
      const flight = el.querySelector('.flight')
      const transform = new DOMMatrixReadOnly(getComputedStyle(flight).transform)
      return { x: transform.e, y: transform.f, color: getComputedStyle(flight).backgroundColor,
        dialogColor: getComputedStyle(el).backgroundColor, interactive: el.querySelector('.scene').classList.contains('revealed') }
    })
    assert(Math.hypot(entering.x - dot.x, entering.y - dot.y) < 28, 'travel should begin at the dot')
    assert.equal(entering.color, 'rgb(37, 99, 235)')
    assert.equal(entering.dialogColor, 'rgba(0, 0, 0, 0)', 'the dialog should not flash full-screen blue')
    assert.equal(entering.interactive, false)
    await page.mouse.up()
    await page.waitForSelector(arcade + ' .scene.revealed')
    assert.equal(await page.$eval(arcade + ' .flight', el => getComputedStyle(el).visibility), 'hidden')
    assert.equal(await page.$eval(arcade + ' .hud', el => /[\u4e00-\u9fff]/.test(el.textContent)), false)
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.scene')).opacity === '1')
    await page.screenshot({ path: screenshot('flow-v6-arcade.png') })
    assert.equal(await page.$(install), null, 'release must not open downloads after long press')
    await page.keyboard.press('ArrowLeft')
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="arcade-score"]').textContent) > 0)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-testid="flow-arcade"]').open)
    await page.waitForFunction(() => document.activeElement.matches('[data-testid="flow-install"]'))
    // Escape restores the trigger's keyboard focus, but the type-sized glyph
    // box must never receive a rectangular outline.
    const returnFocus = await page.$eval('[data-testid="flow-install"]', el => {
      const core = el.querySelector('.dot-core')
      return { visible: el.matches(':focus-visible'), triggerOutline: getComputedStyle(el).outlineStyle,
        coreOutline: getComputedStyle(core).outlineStyle, coreRadius: getComputedStyle(core).borderRadius }
    })
    assert.equal(returnFocus.visible, true, 'keyboard return should remain visible')
    assert.equal(returnFocus.triggerOutline, 'none', 'no rectangular focus outline around the dot glyph')
    assert.equal(returnFocus.coreOutline, 'solid', 'focus ring belongs on the circular dot')
    assert.equal(returnFocus.coreRadius, '50%')
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    await page.keyboard.down('Shift')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Shift')
    await page.waitForSelector(arcade + ' .scene.revealed')
    assert.equal(await page.$eval(arcade, el => el.getAnimations().length), 0)
    // Stay in the blocked downward lane until each life is lost.
    // Retry must restore keyboard input without another click on the board.
    await page.waitForFunction(() => document.activeElement.closest('[data-testid="flow-arcade"]'))
    for (const hp of [2, 1, 0]) {
      await page.keyboard.press('ArrowDown')
      await page.waitForFunction(expected => Number(document.querySelector('[data-testid="arcade-hp"]').textContent) === expected, { timeout: 15000 }, hp)
    }
    await page.waitForSelector(arcade + ' .result button')
    await page.click(arcade + ' .result button')
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="arcade-hp"]').textContent) === 3)
    assert.equal(await page.$eval(arcade + ' [data-testid="arcade-score"]', el => el.textContent), '0')
    assert(await page.$eval(arcade + ' canvas', el => document.activeElement === el), 'Retry must hand focus back to the board')
    await page.keyboard.press('ArrowLeft')
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="arcade-score"]').textContent) > 0, { timeout: 3000 })
    await page.click(arcade + ' .exit')
    await page.waitForFunction(() => !document.querySelector('[data-testid="flow-arcade"]').open)
    const phone = await browser.newPage()
    try {
      await phone.setViewport({ width: 375, height: 740, isMobile: true, hasTouch: true })
      await phone.evaluateOnNewDocument(() => {
        localStorage.setItem('token', 'fixture')
        localStorage.setItem('username', 'rain')
        localStorage.setItem('userId', '42')
      })
      await phone.setRequestInterception(true)
      phone.on('request', req => {
        if (new URL(req.url()).pathname.startsWith('/api/')) {
          return req.respond({ contentType: 'application/json', body: '{"code":200,"data":{}}' })
        }
        return req.continue()
      })
      await phone.goto(base)
      await phone.waitForSelector('[data-testid="flow-install"]')
      const core = await boxOf(phone, '.dot-core')
      const x = core.x + core.width / 2
      const y = core.y + core.height / 2
      await phone.touchscreen.tap(x, y)
      await phone.waitForSelector(install)
      assert(await phone.$eval(install, el => el.scrollWidth <= el.clientWidth + 1))
      await phone.tap(install + ' header button')
      await phone.waitForSelector(install, { hidden: true })
      await phone.tap('[data-testid="flow-pocket"]')
      await phone.waitForSelector('.pocket[open]')
      await phone.tap('.pocket .close')
      await phone.waitForFunction(() => !document.querySelector('.pocket').open)
      await phone.touchscreen.touchStart(x, y)
      await phone.waitForSelector(arcade + '[open]')
      await phone.touchscreen.touchEnd()
      await phone.waitForSelector(arcade + ' .scene.revealed')
      await phone.tap(arcade + ' .directions .left')
      await phone.waitForFunction(() => Number(document.querySelector('[data-testid="arcade-score"]').textContent) > 0)
      assert(await phone.$eval(arcade, el => el.scrollWidth <= el.clientWidth + 1))
      await phone.tap(arcade + ' .exit')
      await phone.waitForFunction(() => !document.querySelector('[data-testid="flow-arcade"]').open)
    } finally {
      await phone.close()
    }
    console.log('PASS: optical clock, canceled drag, long-press dot flight, gameplay, return focus and reduced motion')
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
    await page.screenshot({ path: screenshot('flow-space-v3.png') })
    await page.setViewport({ width: 375, height: 812 })
    assert.equal(await page.$eval('.clock-fallback', el => getComputedStyle(el).visibility), 'visible')
    assert(await page.$eval('dialog', el => el.scrollWidth <= el.clientWidth+1))
    await page.screenshot({ path: screenshot('flow-space-mobile-v3.png') })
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
          await page.screenshot({ path: screenshot('flow-ui-shots/home-history-1440.png') })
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
    await vite.close()
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
