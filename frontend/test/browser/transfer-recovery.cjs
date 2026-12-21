// Disposable loopback stack only. Fail the HTTP response *after* committing
// handover, then contrast it with all completion requests missing the server.
const assert = require('node:assert/strict')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const { account, api, base, browserPage, waitJoined } = require('./meeting-integration.cjs')
const closeBrowser = require('./close-browser.cjs')
assert(process.env.FLOW_INTEGRATION_URL)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const mic = 'button[aria-label="麦克风"]'

async function press(page, label) {
  await page.bringToFront()
  const button = await page.waitForFunction(text => [...document.querySelectorAll('button')].find(
    b => b.offsetWidth && b.textContent.trim() === text && !b.disabled
  ), {}, label)
  await button.click()
  await button.dispose()
}

async function checkRevokedSource(source, target, roomId, pid) {
  const oldPeer = await waitJoined(target)
  await source.bringToFront()
  await source.reload()
  await source.waitForSelector('.home .user-box')
  const result = await source.evaluate(async (roomId, participantId) => {
    const device = sessionStorage.getItem('flow.active.device')
    if (!device || device !== sessionStorage.getItem('test.previousDevice')) return {sameDevice:false}
    const post = async (path, data) => {
      const response = await fetch('/api/meeting/' + path, {
        method:'POST', body:JSON.stringify(data),
        headers:{'Content-Type':'application/json', 'X-Flow-Device':device,
          Authorization:'Bearer ' + localStorage.getItem('token')}
      })
      const body = await response.json()
      return {status:response.status, state:body.data?.state, issued:!!body.data?.joinToken}
    }
    const owner = await post('devices/v1/status', {room:roomId, device})
    const ticket = await post('ticket', {roomId})
    const join = await post('join', {roomId})
    const leave = await post('leave', {participantId})
    return {state:owner.state, ticket:ticket.status, join:join.status, issued:ticket.issued || join.issued, leave:leave.status}
  }, roomId, pid)
  assert.deepEqual(result, {state:'moved', ticket:409, join:409, issued:false, leave:200})
  await target.bringToFront()
  await sleep(1200)
  assert((await waitJoined(target)) === oldPeer, 'a stale client displaced the live connection')
  console.log('PASS previous device reload, ticket and re-entry denied, stale leave ignored')
}

async function trial(browser, scenario) {
  const commit = scenario !== 'NoRequest'
  const user = await account(scenario === 'NoResponse' ? 'Commit' : scenario)
  const token = user.token
  const {roomId} = await api('/meeting/create', {token, data:{roomName:'Fault'}})
  const path = '/meeting/' + roomId
  const roster = () => api(path + '/governance', {token})
  const {page:source} = await browserPage(browser, user)
  const {page:target} = await browserPage(browser, user)
  try {
    await source.bringToFront()
    await source.goto(new URL(path, base).href)
    await waitJoined(source)
    await source.evaluate(() => sessionStorage.setItem('test.previousDevice', sessionStorage.getItem('flow.active.device')))
    const pid = (await roster()).members[0].id
    await source.click(mic)
    await source.waitForSelector(mic + '[aria-pressed=true]')
    await source.click('[data-testid=settings-btn]')
    await source.waitForSelector('.drawer.open')
    await source.$eval('.drawer.open', async el => {
      await new Promise(requestAnimationFrame)
      await Promise.allSettled(el.getAnimations().map(animation => animation.finished))
    })
    await press(source, '通用')
    await press(source, '连接其他设备')
    await source.waitForFunction(() => /^\d{8}$/.test(document.querySelector('.devices strong')?.textContent))
    const code = await source.$eval('.devices strong', el => el.textContent)
    await target.bringToFront()
    await target.setViewport({width:390, height:844})
    await target.goto(new URL('/meeting/companion', base).href)
    await target.waitForSelector('input')
    await target.type('input', code)
    await press(target, '连接')
    await press(target, '接管会议')
    const session = await target.createCDPSession()
    const endpoint = base.origin + '/api/meeting/devices/v1/'
    const patterns = [{urlPattern:endpoint + 'complete', requestStage:commit ? 'Response' : 'Request'}]
    if (scenario === 'NoStatus') patterns.push({urlPattern:endpoint + 'status', requestStage:'Request'})
    await session.send('Fetch.enable', {patterns})
    let dropped = 0, blocked = 0, outageUntil = 0
    session.on('Fetch.requestPaused', ({requestId, request, responseStatusCode}) => {
      if (request.url === endpoint + 'status') {
        if (performance.now() < outageUntil) {
          blocked++
          session.send('Fetch.failRequest', {requestId, errorReason:'Failed'}).catch(() => {})
        } else {
          session.send('Fetch.continueRequest', {requestId}).catch(() => {})
        }
        return
      }
      if (commit && responseStatusCode !== 200) {
        session.send('Fetch.continueRequest', {requestId}).catch(() => {})
        return
      }
      if (dropped === 0) outageUntil = performance.now() + 8000
      dropped++
      session.send('Fetch.failRequest', {requestId, errorReason:'Failed'}).catch(() => {})
    })
    await press(target, '确认接管')
    await waitJoined(target)
    if (commit) {
      await source.waitForFunction(() => location.pathname === '/', {polling:250})
      if (scenario === 'NoStatus') {
        await target.waitForFunction(() => document.body.innerText.includes('正在确认接管'))
        assert.equal(await target.$eval(mic, el => el.getAttribute('aria-pressed')), 'false')
        assert.equal(await target.$eval('[aria-label="扬声器静音"]', el => el.getAttribute('aria-pressed')), 'true')
      }
      // The original client abandoned a committed transfer after ten retries.
      await sleep(7000)
      assert.equal(new URL(target.url()).pathname, path, 'committed destination also left after response loss')
      await target.waitForFunction(() => !document.body.innerText.includes('正在确认接管'))
      await checkRevokedSource(source, target, roomId, pid)
    } else {
      await target.waitForFunction(() => location.pathname === '/', {timeout:35000})
      await source.bringToFront()
      await source.waitForFunction(() => document.body.innerText.includes('交接未完成，已恢复本机'), {timeout:35000})
      await source.click('[data-testid=drawer-close]')
    }
    assert(dropped > 0, 'no failure injected')
    if (scenario === 'NoStatus') {
      assert(dropped <= 10, 'stop submitting after the confirmation retry limit')
      assert(blocked > 0, 'no status request blocked')
    }
    const owner = commit ? target : source
    await waitJoined(owner)
    assert.equal(await owner.$eval(mic, el => el.getAttribute('aria-pressed')), 'false')
    assert(!await owner.evaluate(() => window.__sfu.localStream?.getAudioTracks().some(t => t.readyState === 'live')))
    if (commit) assert.equal(await target.$eval('[aria-label="扬声器静音"]', el => el.getAttribute('aria-pressed')), 'true')
    const latest = await roster()
    assert(latest.host)
    assert.deepEqual(latest.members.map(m => m.id), [pid])
    await owner.click(mic)
    await owner.waitForSelector(mic + '[aria-pressed=true]')
    await owner.click(mic)
    await owner.waitForSelector(mic + '[aria-pressed=false]')
    console.log('PASS', scenario, {dropped,blocked}, 'same seat, host and manual mic')
  } finally {
    await Promise.all([source.browserContext().close(), target.browserContext().close()])
  }
}

async function run() {
  const browser = await puppeteer.launch({
    timeout:90000, executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio']
  })
  try {
    for (const scenario of ['NoStatus','NoResponse','NoRequest']) await trial(browser, scenario)
  } finally { await closeBrowser(browser) }
}
run().catch(e => { console.error(e.name, e.message, e.stack.split('\n').filter(s => s.includes('transfer-recovery.cjs'))); process.exitCode = 1 })
