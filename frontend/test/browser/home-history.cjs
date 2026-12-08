const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const puppeteer = require('../e2e/node_modules/puppeteer-core')

const port = 3193
const base = 'http://localhost:' + port
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  const vite = spawn('npx', ['vite', '--port', String(port), '--strictPort'], {
    cwd: __dirname + '/../..', stdio: 'ignore', detached: true
  })
  let browser
  try {
    let ready = false
    for (let i = 0; i < 100; i++) {
      try { ready = (await fetch(base)).ok } catch {}
      if (ready) break
      await delay(200)
    }
    assert(ready, 'Vite failed to start')
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true, args: ['--no-sandbox']
    })
    const page = await browser.newPage()
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('token', 'fixture')
      localStorage.setItem('username', 'rain')
      localStorage.setItem('role', 'USER')
    })
    let count = 0
    await page.setRequestInterception(true)
    page.on('request', req => {
      const path = new URL(req.url()).pathname
      if (path === '/api/meeting/mine') {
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
          await page.mouse.wheel({ deltaY: 180 })
          await page.waitForFunction(() => document.querySelector('.recent-list').scrollTop > 0)
          assert.equal(await page.evaluate(() => scrollY), pageY, 'wheel escaped list')
          assert(box.height <= 242, 'history too tall')
        }
        const metrics = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }))
        assert(metrics.width <= width, 'horizontal overflow ' + width)
        if (width >= 1024) assert(metrics.height <= height, 'desktop page overflow ' + JSON.stringify(metrics))
        if (count === 8) documentHeight = metrics.height
        if (count >= 50) assert.equal(metrics.height, documentHeight, 'page grew with history')
        console.log(width+'x'+height, count, metrics)
        if (width === 1440 && count === 100) {
          await page.evaluate(() => document.querySelector('.recent-list').scrollTop = 0)
          await page.screenshot({ path: '/tmp/flow-ui-shots/home-history-1440.png' })
        }
      }
    }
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
