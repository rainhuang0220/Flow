// Run from frontend. The fixture exchanges real browser ICE + DTLS over loopback.
const assert = require('node:assert/strict')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const fixtureSocket = require('./fixture-socket.cjs')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function run() {
  const { createServer } = await import('vite')
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
  let browser
  try {
    await server.listen()
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args: ['--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']
    })
    const page = await browser.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await fixtureSocket(page, 1920, 1080)
    await page.setRequestInterception(true)
    page.on('request', req => {
      const path = new URL(req.url()).pathname
      const ok = data => req.respond({contentType:'application/json', body:JSON.stringify({code:200,data})})
      if (path.includes('/room/')) return ok({roomId:'123456789',roomName:'Review',status:1,hostId:1,mode:'open'})
      if (/\/(join|ticket)$/.test(path)) return ok({joinToken:'ticket',participantId:1,displayName:'rain'})
      if (path.endsWith('/floor')) return ok({mode:'open',you:{host:true},hands:[],screenRequests:[],mediaApplied:true})
      if (path.endsWith('/ice')) return ok({iceServers:[]})
      if (path.startsWith('/api/') || path === '/sfu/health') return ok([])
      return req.continue()
    })
    await page.setViewport({width:1360,height:840})
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/meeting/123456789')
    const connected = () => page.waitForFunction(() =>
      window.__sfu?.pc?.connectionState === 'connected' && document.querySelector('[data-testid=conn-chip].connected'))
    await connected()
    await page.evaluate(() => {
      window.__holdAnswer = true
      window.__flowTestSocket.onclose({code:1006})
    })
    await page.waitForFunction(() => !!window.__flowTestSocket.releaseAnswer)
    await wait(250)
    const pending = await page.evaluate(() => ({
      banner: !!document.querySelector('[data-testid=conn-chip].reconnecting'),
      success: document.body.innerText.includes('已重新连接')
    }))
    await page.evaluate(() => {
      window.__holdAnswer = false
      window.__flowTestSocket.releaseAnswer()
    })
    await connected()
    await page.waitForFunction(() => document.body.innerText.includes('已重新连接'))
    console.log('while waiting for WebRTC answer', pending)

    const tile = '.tile.screen canvas.anno-cv'
    const full = '.fs-overlay canvas.anno-cv'
    const ink = selector => page.$eval(selector, c => {
      const pixels = c.getContext('2d').getImageData(0,0,c.width,c.height).data
      let count = 0
      for (let i=3; i<pixels.length; i+=4) if (pixels[i]) count++
      return count
    })
    async function draw(selector, fraction) {
      const {x,y,width,height} = await (await page.$(selector)).boundingBox()
      await page.mouse.move(x+width*.35,y+height*fraction)
      await page.mouse.down()
      await page.mouse.move(x+width*.65,y+height*fraction,{steps:14})
      await page.mouse.up()
      await wait(120)
    }
    await page.click('[data-testid=share-btn]')
    await page.waitForFunction(() => document.querySelector('.tile.screen video')?.videoWidth)
    await wait(400)
    await page.click('[title="互动批注"]')
    await draw(tile,.4)
    const before = await ink(tile)
    await page.click('[aria-label="全屏观看我的共享"]')
    await page.waitForFunction(() => document.querySelector('.fs-overlay video')?.videoWidth)
    await wait(350)
    const expanded = await ink(full)
    await draw(full,.6)
    await page.click('.fs-bar button.strong')
    await wait(350)
    const after = await ink(tile)
    console.log('ink pixels', {before, expanded, after})
    assert.deepEqual(pending, {banner:true,success:false})
    assert(before > 0 && expanded > 0 && after > before * 1.5)
    await page.click('.tile.screen .anno-tool')
    assert.equal(await ink(tile), 0)
    await page.evaluate(() => {
      const send = data => window.__flowTestSocket.onmessage({data:JSON.stringify({type:'broadcast',from:'other',data})})
      send({type:'anno-start', id:'other-1', color:'#2563eb'})
      send({type:'anno-points', id:'other-1', points:[[.2,.5],[.8,.5]]})
      send({type:'anno-end', id:'other-1'})
    })
    assert(await ink(tile) > 0)
    await page.click('[aria-label="全屏观看我的共享"]')
    await wait(350)
    assert(await ink(full) > 0)
    await page.click('.fs-stage .anno-tool')
    await page.click('.fs-bar button.strong')
    await wait(350)
    assert.equal(await ink(tile), 0)
    await draw(tile,.45)
    await page.click('[data-testid=share-btn]')
    await page.waitForSelector(tile, {hidden:true})
    await page.click('[data-testid=share-btn]')
    await page.waitForFunction(() => document.querySelector('.tile.screen video')?.videoWidth)
    assert.equal(await ink(tile), 0, 'a new share must start blank')
    // Exhaust one real media deadline, then retry explicitly. No real mic is used.
    await page.evaluate(() => {
      window.__holdAnswer = true
      window.__sfu._maxReconnectAttempts = 1
      window.__flowTestSocket.onclose({code:1006})
    })
    await page.waitForSelector('.failed .btn-primary', {timeout:22000})
    assert.equal(await page.$eval('.failed-title', el => el.textContent), '媒体连接未恢复')
    await page.evaluate(() => { window.__holdAnswer = false })
    await page.click('.failed .btn-primary')
    await connected()
    assert.equal(await page.evaluate(() => window.__sfu._reconnectAttempts), 0)
    assert.deepEqual(errors, [])
    console.log('PASS: media readiness, shared ink, clear, share reset, timeout and manual retry')
  } finally {
    await browser?.close()
    await server.close()
  }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
