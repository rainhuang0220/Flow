// An isolated test stack and Chrome's synthetic microphone. Never route sound
// to physical devices. Resolve the first sink selection out of order.
const assert = require('node:assert/strict')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const { account, api, base, browserPage, waitJoined } = require('./meeting-integration.cjs')
const closeBrowser = require('./close-browser.cjs')
assert(process.env.FLOW_INTEGRATION_URL)

async function run() {
  const user = await account('Listen')
  const room = await api('/meeting/create', {token:user.token, data:{roomName:'Output'}})
  const browser = await puppeteer.launch({
    timeout:90000, executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio']
  })
  try {
    const {page} = await browserPage(browser, user)
    let joins = 0
    page.on('request', req => { if (new URL(req.url()).pathname === '/api/meeting/join') joins++ })
    await page.evaluateOnNewDocument(() => {
      const { mediaDevices } = navigator
      const enumerate = mediaDevices.enumerateDevices.bind(mediaDevices)
      const outputs = ['slow', 'headset', 'removed'].map(deviceId => ({kind:'audiooutput', deviceId, label:deviceId}))
      mediaDevices.enumerateDevices = async () => [...(await enumerate()).filter(d => d.kind !== 'audiooutput'), ...outputs]
      window.routing = { ready:false, events:[] }
      HTMLMediaElement.prototype.setSinkId = async function (id) {
        if (!this.matches('.mp-replay')) return
        const state = window.routing
        if (id === 'slow') {
          await new Promise((resolve, reject) => {
            state.finish = fail => fail ? reject(new Error('removed')) : resolve()
          })
        }
        if (id === 'removed') throw new Error('unavailable')
        state.current = id
        state.ready = true
        state.events.push(id)
      }
    })
    await page.goto(new URL('/meeting/' + room.roomId + '?prepare=1', base).href)
    await page.waitForSelector('#mp-out option[value="headset"]')
    await page.click('.mp-tools button')
    await page.waitForSelector('.mp-live')
    await new Promise(resolve => setTimeout(resolve, 650))
    await page.click('.mp-tools button:nth-child(2)')
    await page.waitForFunction(() => window.routing.ready && !document.querySelector('.mp-replay').muted)
    const state = () => page.$eval('.mp-replay', el => ({
      route:window.routing.current, muted:el.muted, warning:document.body.innerText.includes('无法切换到所选扬声器')
    }))
    for (const rejected of [false, true]) {
      await page.evaluate(() => { window.routing.finish = null; window.routing.events = [] })
      await page.select('#mp-out', 'slow')
      await page.waitForFunction(() => !!window.routing.finish)
      await page.select('#mp-out', 'headset')
      const whilePending = await state()
      const controlsWhilePending = await page.$eval('.mp-replay', el => el.controls)
      await page.evaluate(fail => window.routing.finish(fail), rejected)
      await page.waitForFunction(() => window.routing.events.includes('headset'))
      assert.deepEqual(await state(), {route:'headset', muted:false, warning:false}, 'only the last output selection can win')
      assert.equal(whilePending.muted, true, 'playback unlocked while stale routing was outstanding')
      assert.equal(controlsWhilePending, false, 'native volume controls exposed an unconfirmed output')
    }
    await page.select('#mp-out', 'removed')
    await page.waitForFunction(() => document.body.innerText.includes('无法切换到所选扬声器'))
    assert.equal((await state()).muted, true)
    assert.equal(await page.$eval('.mp-replay', el => el.controls), false)
    await page.select('#mp-out', 'headset')
    await page.waitForFunction(() => !document.querySelector('.mp-replay').muted)
    assert.deepEqual(await state(), {route:'headset', muted:false, warning:false})
    await page.evaluate(() => { window.routing.finish = null })
    await page.select('#mp-out', 'slow')
    await page.waitForFunction(() => !!window.routing.finish)
    await page.evaluate(() => { window.oldReplay = document.querySelector('.mp-replay') })
    assert.equal(joins, 0)
    await page.click('.mp-btn-primary')
    await waitJoined(page)
    await page.evaluate(() => window.routing.finish(false))
    assert(await page.evaluate(() => window.oldReplay.paused && !window.oldReplay.hasAttribute('src')))
    assert.equal(joins, 1)
    assert.equal(await page.$eval('button[aria-label="麦克风"]', el => el.getAttribute('aria-pressed')), 'false')
    console.log('PASS output race, stale failure, blocked route, explicit retry, teardown and muted entry')
  } finally { await closeBrowser(browser) }
}
run().catch(e => { console.error(e.name, e.message, e.stack.split('\n').filter(s => s.includes('prep-output.cjs'))); process.exitCode = 1 })
