const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const puppeteer = require('../e2e/node_modules/puppeteer-core')

const port = Number(process.env.FLOW_HOME_PORT || 5174)
const base = 'http://127.0.0.1:' + port
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const floor = {
  mode: 'open', you: {host:true}, publicPopupStyle:'rail', publicPopupGen:0, floorParticipantId: null, screenParticipantId: null,
  hands: [], screenRequests: [], mediaApplied: true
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
    assert(ready, 'Vite failed to start\n' + viteLog.slice(-1500))
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true,
      args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']
    })
    const page = await browser.newPage()
    page.on('pageerror', err => console.error('PAGE', err.message))
    page.on('console', msg => {
      if (msg.type() === 'error') console.error('CONSOLE', msg.text())
    })
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('token', 'fixture')
      localStorage.setItem('userId', '1')
      localStorage.setItem('username', 'rain')
      localStorage.setItem('displayName', 'rain')
      localStorage.setItem('role', 'USER')
      const Original = WebSocket
      function FlowSocket(url, protocols) {
        if (!String(url).includes('/sfu/')) return new Original(url, protocols)
        window.__flowTestSocket = this
        this.readyState = 0
        const pc = new RTCPeerConnection()
        let chain = Promise.resolve()
        this.send = (raw) => {
          let msg
          try { msg = JSON.parse(raw) } catch { return }
          if (msg.type !== 'offer' || !msg.data || !msg.data.sdp) return
          chain = chain.then(async () => {
            await pc.setRemoteDescription(msg.data.sdp)
            const answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
            if (this.onmessage) {
              this.onmessage({ data: JSON.stringify({ type: 'answer', data: { sdp: pc.localDescription } }) })
            }
          }).catch(err => console.error('fake-sfu', err && err.message))
        }
        this.close = () => { this.readyState = 3 }
        this.addEventListener = () => {}
        this.removeEventListener = () => {}
        setTimeout(() => {
          this.readyState = 1
          if (this.onopen) this.onopen({})
          if (this.onmessage) {
            this.onmessage({ data: JSON.stringify({ type: 'joined', data: { peer_id: 'self', participants: [], chat: 1 } }) })
          }
        }, 30)
      }
      FlowSocket.CONNECTING = 0
      FlowSocket.OPEN = 1
      FlowSocket.CLOSING = 2
      FlowSocket.CLOSED = 3
      window.WebSocket = FlowSocket
      if (navigator.mediaDevices) {
        navigator.mediaDevices.getDisplayMedia = async () => {
          const canvas = document.createElement('canvas')
          canvas.width = 32
          canvas.height = 32
          const g = canvas.getContext('2d')
          g.fillStyle = '#246'
          g.fillRect(0, 0, 32, 32)
          const stream = canvas.captureStream(5)
          window.__flowShareTrack = stream.getVideoTracks()[0]
          return stream
        }
      }
    })
    let fixtureHost = true
    const invitations = []
    await page.setRequestInterception(true)
    page.on('request', req => {
      const path = new URL(req.url()).pathname
      const ok = (data) => req.respond({ contentType: 'application/json', body: JSON.stringify({ code: 200, data }) })
      if (path === '/api/meeting/room/123456789') {
        return ok({ roomId: '123456789', roomName: '验收会议', status: 1, hostId: 1, mode: 'open', hasPassword: false })
      }
      if (path === '/api/meeting/join') return delay(600).then(() => ok({ joinToken: 'ticket', participantId: 1, displayName: 'rain' }))
      if (path === '/api/meeting/123456789/floor') return ok({...floor,you:{host:fixtureHost}})
      if (path === '/api/meeting/123456789/public-popup-style') {
        assert(fixtureHost,'member attempted a style mutation')
        const {style}=JSON.parse(req.postData())
        if (style !== floor.publicPopupStyle) {
          floor.publicPopupStyle=style; floor.publicPopupGen++
        }
        return ok({...floor,you:{host:fixtureHost}})
      }
      if (path === '/api/meeting/participants/123456789') return ok([])
      if (path === '/api/friends') return ok({items:[{friendshipId:1,username:'alex',displayName:'Alex'},{friendshipId:2,username:'aurora',displayName:'Aurora'}]})
      if (path === '/api/invitations') {
        const body = JSON.parse(req.postData())
        invitations.push(body)
        if (body.username === 'aurora' && invitations.length === 2) return ok({status:'EXPIRED', enterable:false})
        return ok({status:'PENDING', enterable:true})
      }
      if (path === '/api/meeting/ice') return ok({ iceServers: [] })
      if (path === '/sfu/health') return req.respond({ contentType: 'application/json', body: '{"rooms":1,"peers":1}' })
      if (path.startsWith('/api/')) return ok({})
      return req.continue()
    })

    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(base)
    await page.waitForSelector('[data-testid="create-meeting"]')
    await page.evaluate(async () => {
      const { toast } = await import('/src/utils/feedback.js')
      toast.info('主持人已结束会议', 'meeting-end')
      const { default: router } = await import('/src/router/index.js')
      await router.push('/meeting/123456789')
    })
    await page.waitForSelector('.stage .tile')
    assert.equal(await page.$('.skeleton-tile'), null, 'loading must not overlay a real participant tile')
    await page.waitForFunction(() => ![...document.querySelectorAll('.fb-toast')].some(el => el.textContent.includes('主持人已结束会议')))
    console.log('PASS: no blocking join skeleton or old meeting-end toast')
    await page.waitForSelector('[data-testid=conn-chip].connected', { timeout: 15000 })
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="share-btn"] .share-label')
      return el && el.textContent.includes('共享屏幕')
    }, { timeout: 15000 })
    const slotHidden = await page.$eval('[data-testid="slot-chat"]', el => getComputedStyle(el).display === 'none')
    assert.equal(slotHidden, true, 'chat does not open when first joining')
    await page.click('[data-testid="share-btn"]')
    await page.waitForFunction(() => document.querySelector('[data-testid="share-btn"] .share-label').textContent.includes('停止共享'), { timeout: 10000 })
    console.log('PASS: share button shows 停止共享')

    for (const [width, height] of [[320, 568], [375, 812], [768, 1024], [1440, 900]]) {
      await page.setViewport({ width, height })
      await delay(100)
      const box = await page.$eval('[data-testid="share-btn"]', el => {
        const r = el.getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, text: el.innerText }
      })
      const metrics = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight
      }))
      assert(box.text.includes('停止共享'), width + ' lost the stop label ' + box.text)
      assert(box.top >= -1 && box.bottom <= height + 1, width + ' share button outside ' + JSON.stringify(box))
      assert(box.left >= -1 && box.right <= width + 1, width + ' share button clipped ' + JSON.stringify(box))
      assert(metrics.width <= width + 1, 'horizontal overflow ' + width + ' ' + JSON.stringify(metrics))
      console.log(width + 'x' + height, box.text.replace(/\s+/g, ' '), metrics)
    }

    await page.setViewport({ width: 320, height: 568 })
    const localMeter = await page.$eval('.stage .tile', el => ({
      ring: !!el.querySelector('.level-ring'),
      mute: !!el.querySelector('.tag-ico'),
      bars: !!el.querySelector('.lv')
    }))
    assert(localMeter.ring !== localMeter.mute, 'local tile shows either the level ring or the mute icon')
    assert.equal(localMeter.bars, false, 'level bars must be gone')
    const barCount = await page.$$eval('[data-testid="network-bars"] .nq-bar', nodes => nodes.length)
    assert.equal(barCount, 3)
    await page.click('[data-testid=conn-chip]')
    await page.waitForSelector('[data-testid=network-quality-pop]')
    const pop = await page.$eval('[data-testid=network-quality-pop]', el => {
      const r = el.getBoundingClientRect()
      return { text: el.innerText, left: r.left, right: r.right, top: r.top }
    })
    assert(pop.text.includes('往返时延') && pop.text.includes('丢包率') && pop.text.includes('抖动') && pop.text.includes('音频下行'), pop.text)
    assert(pop.text.includes('完整连接诊断'), pop.text)
    assert(pop.left >= -1 && pop.right <= 321 && pop.top >= 0, JSON.stringify(pop))
    await page.click('[data-testid=open-connection-diagnostics]')
    await page.waitForSelector('#connection-settings', { visible: true })
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.settings-nav button')].find(el => el.textContent.trim() === '音频')
      button.click()
    })
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('.drawer.open') && !document.querySelector('[data-testid=network-quality-pop]'))

    await page.setViewport({ width: 375, height: 812 })
    await page.click('[data-testid=conn-chip]')
    await page.waitForSelector('[data-testid=network-quality-pop]')
    const pop375 = await page.$eval('[data-testid=network-quality-pop]', el => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, width: document.documentElement.scrollWidth }
    })
    assert(pop375.left >= -1 && pop375.right <= 376, JSON.stringify(pop375))
    assert(pop375.width <= 376, 'popover overflow ' + JSON.stringify(pop375))
    await page.keyboard.press('Escape')

    await page.setViewport({ width: 1440, height: 900 })
    await delay(200)
    const hit = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="settings-btn"]')
      const r = el.getBoundingClientRect()
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return {
        box: { top: r.top, left: r.left, width: r.width, height: r.height },
        top: top ? (top.getAttribute('data-testid') || top.className || top.tagName) : null
      }
    })
    console.log('settings hit', JSON.stringify(hit))
    await page.mouse.click(hit.box.left + 3, hit.box.top + 3)
    await page.waitForSelector('[data-testid="settings-panel"]')
    await page.waitForFunction(() => document.querySelector('.drawer-title')?.textContent === '会议设置')
    assert.equal(await page.$('.drawer-tabs'), null)
    await delay(350)
    await page.screenshot({path:'/tmp/flow-interaction-settings.png'})
    await page.evaluate(() => {
      const audio = [...document.querySelectorAll('.settings-nav button')].find(el => el.textContent.trim() === '音频')
      audio.click()
    })
    await page.waitForFunction(() => document.querySelector('.settings-nav button[aria-pressed="true"]')?.textContent.trim() === '音频')
    await page.evaluate(() => {
      const test = [...document.querySelectorAll('.device-test button')].find(el => el.textContent.trim() === '测试麦克风')
      test.click()
    })
    await page.waitForFunction(() => document.querySelector('.device-test')?.innerText.includes('停止测试'), {timeout:10000})
    assert.equal(await page.$eval('[aria-label="麦克风"]',el=>el.getAttribute('aria-pressed')), 'false')
    await page.evaluate(()=>[...document.querySelectorAll('.device-test button')].find(b=>b.textContent.trim()==='停止测试')?.click())
    await page.click('.settings-nav button:nth-child(2)')
    await page.waitForFunction(() => document.body.innerText.includes('连接诊断'))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('.drawer.open'))
    const stage = await page.$eval('.stage', el => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 40)
    assert(stage, 'main stage missing after closing settings')
    assert(await page.$eval('[data-testid="share-btn"]', el => el.innerText.includes('停止共享')))
    console.log('PASS: closing settings leaves the shared stage')
    await page.click('[data-testid=participants-btn]')
    await page.waitForFunction(() => document.querySelector('.drawer-title')?.textContent === '参与者')
    await page.keyboard.press('Escape')
    await page.click('[data-testid=invite-btn]')
    await page.waitForSelector('[data-testid=invite-person-alex]')
    const bulk = '[data-testid=invite-select-all]'
    const selectedNames = () => page.$$eval('.invite-dialog input:checked', rows => rows.map(row => row.value))
    await page.click(bulk)
    assert.deepEqual(await selectedNames(), ['alex', 'aurora'])
    assert.equal(await page.$eval(bulk, button => button.innerText), '取消全选')
    await page.click(bulk)
    assert.deepEqual(await selectedNames(), [])
    await page.click('[data-testid=invite-person-aurora]')
    const search = '.invite-dialog input[type=search]'
    await page.type(search, 'alex')
    await page.click(bulk)
    assert.deepEqual(await selectedNames(), ['alex'])
    await page.click(bulk)
    await page.$eval(search, input => { input.value = ''; input.dispatchEvent(new Event('input')) })
    assert.deepEqual(await selectedNames(), ['aurora'])
    await page.click('[data-testid=invite-person-aurora]')
    await page.click(bulk)
    assert.match(await page.$eval('[data-testid=invite-send]', el => el.textContent), /2 位好友/)
    await page.screenshot({path:'/tmp/flow-interaction-invite.png'})
    await page.click('[data-testid=invite-send]')
    await page.waitForSelector('.invite-dialog [role=alert]')
    assert.deepEqual(await selectedNames(), ['aurora'])
    await page.click('[data-testid=invite-send]')
    await page.waitForSelector('.invite-dialog', {hidden:true})
    await page.waitForFunction(() => document.querySelector('.fb-toast.success')?.textContent.includes('已邀请 1 位好友'))
    assert.deepEqual(invitations.map(row => row.username), ['alex', 'aurora', 'aurora'])
    assert.equal(invitations[1].clientRequestId, invitations[2].clientRequestId)
    await page.click('[data-testid=invite-btn]')
    await page.waitForSelector('[data-testid=invite-person-alex]')
    assert.equal(await page.$('.invite-dialog input:checked'), null)
    console.log('PASS: retry only failed invitations, close on success and clear selection')
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      const send = data => window.__flowTestSocket.onmessage({data:JSON.stringify({type:'chat-message',data})})
      send({clientMessageId:'public-one',scope:'room',senderParticipantId:2,senderName:'Alex',text:'可以说慢一点吗？'})
      send({clientMessageId:'private-one',scope:'direct',senderParticipantId:2,senderName:'Alex',recipientParticipantId:1,text:'PRIVATE-SECRET'})
    })
    await page.waitForSelector('.chat-floats.chat-floats--rail .chat-float-item')
    assert.match(await page.$eval('.chat-floats', el => el.innerText), /可以说慢一点吗/)
    assert.doesNotMatch(await page.$eval('.chat-floats', el => el.innerText), /PRIVATE-SECRET/)
    await delay(400)
    await page.screenshot({path:'/tmp/flow-interaction-bubble.png'})
    await page.waitForFunction(() => !document.querySelector('.chat-floats .chat-float-item'), {timeout:8000})
    console.log('PASS: public bubble appears and fades; private text excluded')
    const settingsRect=await page.$eval('[data-testid=settings-btn]',e=>{const r=e.getBoundingClientRect();return {x:r.left+3,y:r.top+3}})
    await page.mouse.click(settingsRect.x,settingsRect.y)
    await page.waitForSelector('[data-testid=settings-panel]',{visible:true})
    await delay(350)
    await page.click('.settings-nav button:nth-child(3)')
    assert.equal(await page.$$eval('[data-testid=public-popup-style] .popup-style-option',els=>els.length),2)
    assert.equal(await page.$$eval('[data-testid=public-popup-style] .popup-style-example .chat-float-item',els=>els.length),2)
    assert.equal(await page.$$('.popup-style-option-title, .popup-style-note').then(els=>els.length),0, 'no redundant visible labels')
    for (const width of [320,375,768,1440]) {
      await page.setViewport({width,height:900})
      await delay(200)
      assert(await page.$$eval('.popup-style-option',els=>els.every(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=window.innerWidth+1&&el.scrollWidth<=el.clientWidth+1})), 'preview overflow at '+width)
    }
    for (const style of ['glass','rail']) {
      await page.click('[data-testid=public-popup-style-'+style+']')
      await page.waitForFunction(s=>{const el=document.querySelector('[data-testid=public-popup-style-'+s+']');return el?.getAttribute('aria-pressed')==='true'&&!el.disabled}, {}, style)
      assert.equal(floor.publicPopupStyle,style)
      assert(await page.$eval('.drawer',el=>el.classList.contains('open')))
      assert.equal(await page.$$('.chat-floats .chat-float-item').then(els=>els.length),0)
      await page.screenshot({path:'/tmp/flow-polish-'+style+'.png'})
    }
    await page.keyboard.press('Escape')
    await page.waitForFunction(()=>!document.querySelector('.drawer.open'))
    console.log('PASS: two inline reminder previews; host applies style without closing settings or emitting bubbles')

    await page.focus('[data-testid="share-btn"]')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('[data-testid="share-btn"] .share-label').textContent.includes('共享屏幕'))
    await page.keyboard.press('s')
    await page.waitForFunction(() => document.querySelector('[data-testid="share-btn"] .share-label').textContent.includes('停止共享'))
    console.log('PASS: Enter and the s key go through the same share control')

    const stopped = await page.evaluate(() => {
      const track = window.__flowShareTrack
      if (!track) return 'missing'
      track.onended && track.dispatchEvent(new Event('ended'))
      try { track.stop() } catch {}
      return track.readyState
    })
    console.log('capture track after stop', stopped)
    await page.waitForFunction(() => document.querySelector('[data-testid="share-btn"] .share-label').textContent.includes('共享屏幕'))
    console.log('PASS: stopping the capture track clears 停止共享')

    // A late-joining ordinary member sees the room style and cannot edit it.
    fixtureHost = false
    floor.publicPopupStyle='glass'; floor.publicPopupGen++
    await page.evaluateOnNewDocument(()=>{localStorage.setItem('userId','2')})
    await page.goto(base+'/meeting/123456789',{waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>document.querySelector('.chat-floats.chat-floats--glass'))
    const rect=await page.$eval('[data-testid=settings-btn]',e=>{const r=e.getBoundingClientRect();return {x:r.left+3,y:r.top+3}})
    await page.mouse.click(rect.x,rect.y)
    await page.waitForSelector('[data-testid=settings-panel]',{visible:true})
    await delay(350)
    await page.click('.settings-nav button:nth-child(3)')
    await page.waitForFunction(()=>{const s=document.querySelector('[data-testid=public-popup-style-glass]');return s?.disabled && s.getAttribute('aria-pressed')==='true'})
    floor.publicPopupStyle='caption'; floor.publicPopupGen++
    await page.evaluate(()=>window.__flowTestSocket.onmessage({data:JSON.stringify({type:'broadcast',data:{type:'floor-state',source:'sfu',floorGen:0,screenGen:0}})}))
    await page.waitForFunction(()=>{const s=document.querySelector('[data-testid=public-popup-style-rail]');return s?.disabled && s.getAttribute('aria-pressed')==='true'})
    await page.keyboard.press('Escape')
    console.log('PASS: late member receives style, cannot edit and follows host update')

    const other = await browser.newPage()
    await other.goto('about:blank')
    await other.bringToFront()
    await delay(1500)
    const background = await page.evaluate(() => ({
      visibility: document.visibilityState,
      chip: document.querySelector('[data-testid="conn-chip"]')?.textContent || ''
    }))
    await page.bringToFront()
    console.log('tab switch', JSON.stringify(background))
    console.log('PASS: meeting dock path')
  } finally {
    if (browser) await browser.close()
    try { process.kill(-vite.pid, 'SIGTERM') } catch {}
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
