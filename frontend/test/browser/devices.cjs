const closeBrowser=require('./close-browser.cjs')
// Real browser ICE, DTLS, video, audio and DataChannel, synthetic devices and signaling.
const assert = require('node:assert/strict')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const fixtureSocket = require('./fixture-socket.cjs')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function run() {
  const {createServer} = await import('vite')
  const app = await createServer({
    server:{host:'127.0.0.1',port:0,hmr:false},
    // A closing page's keepalive can outlive Puppeteer's interception.
    // Keep the fixture isolated from any development backend.
    plugins:[{name:'fixture-api',configureServer(server){
      server.middlewares.use('/api',(_req,res)=>res.writeHead(204).end())
    }}]
  })
  let browser
  const errors = []
  try {
    await app.listen()
    const base = 'http://127.0.0.1:' + app.httpServer.address().port
    browser = await puppeteer.launch({
      timeout:90000,
      executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args:['--mute-audio','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required']
    })
    let offer, answer, owner, moved = false, next, joins = 0, leaves = 0
    async function entry(path) {
      const page = await browser.newPage()
      page.setDefaultTimeout(16000)
      // A cold Vite compile can overlap the 50-seat run. Keep the shorter
      // action deadline once the application has loaded.
      page.setDefaultNavigationTimeout(60000)
      // Several test devices share one browser. Background tabs do not receive animation frames.
      const waitForFunction = page.waitForFunction.bind(page)
      page.waitForFunction = (fn,options,...args) => waitForFunction(fn,{polling:100,...options},...args)
      await page.setViewport({width:1360, height:840})
      await fixtureSocket(page, 1280, 720)
      page.on('pageerror', e => { errors.push(e.message); console.error('pageerror',e.message) })
      page.on('console', msg => { if (msg.type()==='error') console.error(msg.text().slice(0,160)) })
      await page.setRequestInterception(true)
      page.on('request', req => {
        const url = new URL(req.url()).pathname
        const ok = data => req.respond({contentType:'application/json',body:JSON.stringify({code:200,data})})
        const key = req.headers()['x-flow-device']
        if (url.includes('/room/')) return ok({roomId:'123456789',roomName:'Device test',status:1,hostId:1,mode:'open'})
        if (url.endsWith('/floor')) return ok({mode:'open',you:{host:true},hands:[],screenRequests:[],mediaApplied:true})
        if (url.endsWith('/ice')) return ok({iceServers:[]})
        if (url.endsWith('/join')) {
          assert.match(key,/^[0-9a-f]{32}$/)
          owner = key
          joins++
        }
        if (url.endsWith('/ticket')) assert.equal(key,next)
        if (/\/(join|ticket)$/.test(url)) return ok({deviceVersion:1,joinToken:'test',participantId:1,displayName:'rain'})
        if (url.endsWith('/leave')) leaves++
        if (url.includes('/devices/v1/')) {
          const body = JSON.parse(req.postData())
          if (url.endsWith('/offer')) { offer=body.sdp; answer = null; return ok({code:'12345678'}) }
          if (url.endsWith('/poll')) return ok({sdp:answer})
          if (url.endsWith('/read')) return ok({sdp:offer,room:'123456789'})
          if (url.endsWith('/answer')) { answer=body.sdp; return ok({state:'ok'}) }
          if (url.endsWith('/transfer')) {
            assert.equal(body.device,owner)
            assert.notEqual(body.next,owner)
            next=body.next
            return ok({state:'pending'})
          }
          if (url.endsWith('/complete')) {
            assert.equal(body.device,next)
            moved = true
            return ok({state:'primary'})
          }
          if (url.endsWith('/status')) return ok({state:moved ? 'moved' : 'pending'})
        }
        if (url.startsWith('/api/') || url === '/sfu/health') return ok([])
        return req.continue()
      })
      await page.goto(base+path)
      return page
    }
    async function press(page,label) {
      await page.bringToFront()
      const handle = await page.waitForFunction(text=>[...document.querySelectorAll('button')].find(b=>b.offsetWidth && b.textContent.trim()===text && !b.disabled),{},label)
      await handle.click()
    }
    const primary = await entry('/meeting/123456789')
    await primary.waitForSelector('.mp',{timeout:60000})
    await primary.waitForSelector('[data-testid=conn-chip].connected')
    await primary.click('[data-testid=share-btn]')
    await primary.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth)
    // A static canvas supplies no new frames to a late WebRTC subscriber.
    await primary.evaluate(() => {
      const ctx = window.__flowShareTrack.canvas.getContext('2d')
      setInterval(() => ctx.fillRect(0,0,1,1),200)
    })
    await primary.click('[data-testid=settings-btn]')
    await delay(400)
    await press(primary,'通用')
    async function pair(width, height) {
      await press(primary,'连接其他设备')
      await primary.waitForFunction(()=>document.body.innerText.includes('12345678'))
      const remote = await entry('/meeting/companion')
      await remote.setViewport({width, height})
      await remote.waitForSelector('input',{visible:true})
      await remote.type('input','12345678')
      await press(remote,'连接')
      await remote.waitForFunction(()=>document.querySelector('video')?.videoWidth)
      return remote
    }
    const phone = await pair(390,844)
    const tablet = await pair(1024,768)
    assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true)
    assert.equal(await phone.evaluate(()=>document.querySelector('audio').paused),true)
    assert.equal(await tablet.evaluate(()=>document.querySelector('audio').paused),true)
    await press(phone,'本机接听')
    await phone.waitForFunction(()=>document.querySelector('h2')?.textContent.includes('本机接听'))
    const blocked=process.argv.includes('--blocked-input')
    if(blocked || process.argv.includes('--drop-primary')){
      await phone.evaluate(()=>{
        const capture=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        navigator.mediaDevices.getUserMedia=async constraints=>{
          const stream=await capture(constraints)
          window.testCapture=stream.getAudioTracks()[0]
          return stream
        }
      })
    }
    if(blocked){
      // Reject exactly one attempt to consume the companion receiver.
      await primary.evaluate(()=>{
        const play=HTMLMediaElement.prototype.play
        HTMLMediaElement.prototype.play=function(){
          if(this instanceof HTMLAudioElement && !this.isConnected && this.srcObject?.getAudioTracks().length){
            HTMLMediaElement.prototype.play=play
            window.rejectedPlayer=this
            return Promise.reject(new DOMException('Playback blocked','NotAllowedError'))
          }
          return play.call(this)
        }
      })
      await press(phone,'开麦')
      await primary.waitForFunction(()=>document.body.innerText.includes('无法接收副设备的声音')
        && !window.__sfu.audioSender?.track && window.rejectedPlayer?.muted && !window.rejectedPlayer.srcObject)
      await phone.waitForFunction(()=>window.testCapture?.readyState==='ended' && document.querySelector('audio').paused)
      await press(phone,'本机接听')
      await phone.waitForFunction(()=>document.querySelector('h2')?.textContent.includes('本机接听'))
      console.log('PASS: blocked playback releases companion capture and detaches the muted player')
    }
    await press(phone,'开麦')
    await primary.waitForFunction(()=>window.__sfu?.audioSender?.track?.readyState === 'live')
    await press(tablet,'本机接听')
    await tablet.waitForFunction(()=>document.body.innerText.includes('其他设备接听'))
    await press(tablet,'批注')
    const box = await (await tablet.$('.anno-cv')).boundingBox()
    await tablet.mouse.move(box.x+box.width*.35, box.y+box.height*.5)
    await tablet.mouse.down()
    await tablet.mouse.move(box.x+box.width*.65, box.y+box.height*.5,{steps:10})
    await tablet.mouse.up()
    await primary.bringToFront()
    await primary.waitForFunction(()=>{
      const c = document.querySelector('.tile.screen .anno-cv')
      return c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x!==0)
    })
    assert.equal(joins,1)
    console.log('PASS: one seat, desktop video, phone microphone, tablet annotation, exclusive audio')
    if(process.argv.includes('--drop-primary')){
      assert.equal(await phone.evaluate(()=>window.testCapture.readyState),'live')
      const start=performance.now()
      await primary.close()
      for(const remote of [phone,tablet]){
        await remote.waitForFunction(()=>document.body.innerText.includes('设备已断开'),{timeout:45000})
        assert(await remote.evaluate(()=>Array.from(document.querySelectorAll('video,audio'))
          .every(el=>!el.srcObject && el.paused)))
      }
      assert.equal(await phone.evaluate(()=>window.testCapture.readyState),'ended')
      assert.equal(joins,1)
      assert.deepEqual(errors,[])
      console.log('PASS: primary closed, both companions released media after ms',Math.round(performance.now()-start))
      return
    }
    if (process.argv.includes('--30min')) {
      const start = performance.now()
      let previous = [0,0]
      for(let minute=1;minute<=30;minute++) {
        await delay(Math.max(0,start+60000*minute-performance.now()))
        const decoded = await Promise.all([phone,tablet].map(p=>p.evaluate(()=>
          document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames)))
        assert(decoded.every((n,i)=>n>previous[i]), 'both receivers need fresh frames')
        assert(await primary.evaluate(()=>window.__sfu.audioSender?.track?.readyState==='live'))
        assert(await phone.evaluate(()=>!document.querySelector('audio').paused))
        assert(await tablet.evaluate(()=>document.querySelector('audio').paused))
        assert.equal(joins,1)
        assert.deepEqual(errors,[])
        console.log(JSON.stringify({minute,decoded,joins,elapsed:Math.round(performance.now()-start)}))
        previous=decoded
      }
    }
    await phone.evaluate(()=>navigator.mediaDevices.dispatchEvent(new Event('devicechange')))
    await phone.waitForFunction(()=>document.querySelector('audio').paused && document.body.innerText.includes('音频设备发生变化'))
    await primary.waitForFunction(()=>!window.__sfu.audioSender?.track)
    await primary.click('[aria-label="扬声器静音"]')
    await press(tablet,'本机接听')
    await tablet.waitForFunction(()=>document.querySelector('h2')?.textContent.includes('本机接听'))
    assert.equal(await primary.$eval('[aria-label="扬声器静音"]',b=>b.getAttribute('aria-pressed')),'true')
    await press(tablet,'开麦')
    await primary.waitForFunction(()=>window.__sfu?.audioSender?.track?.readyState === 'live')
    await press(primary,'收回音频')
    await primary.waitForFunction(()=>!window.__sfu.audioSender?.track)
    await tablet.waitForFunction(()=>document.querySelector('audio').paused && !document.body.innerText.includes('闭麦'))
    assert.equal(await primary.$eval('[aria-label="扬声器静音"]',b=>b.getAttribute('aria-pressed')),'true')
    console.log('PASS: device change, audio reassignment, forced reclaim without speaker fallback')
    await press(phone,'接管会议')
    await press(phone,'确认接管')
    await phone.waitForSelector('[data-testid=conn-chip].connected')
    await primary.waitForFunction(()=>location.pathname==='/')
    assert.equal(moved,true)
    assert.equal(joins,1)
    assert.equal(leaves,0)
    assert.equal(await phone.evaluate(()=>!!window.__sfu.audioSender?.track),false)
    assert.equal(await phone.$eval('[aria-label="扬声器静音"]',b=>b.getAttribute('aria-pressed')),'true')
    assert.deepEqual(errors,[])
    console.log('PASS: explicit handover, muted destination, previous page does not leave the shared seat')
  } finally {
    await closeBrowser(browser)
    await app.close()
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
