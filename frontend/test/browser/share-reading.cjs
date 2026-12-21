// Run from frontend. The fixture exchanges real browser ICE + DTLS over loopback.
const assert = require('node:assert/strict')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const fixtureSocket = require('./fixture-socket.cjs')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function run() {
  const { createServer } = await import('vite')
  const server = await createServer({
    server: { host: '127.0.0.1', port: 0, hmr:false }
  })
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
    await page.evaluateOnNewDocument(() => {window.__flowInk = true})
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
      const s = window.__flowTestSocket
      const send = s.send
      window.sent = []
      s.send = raw => {
        const msg = JSON.parse(raw)
        if (msg.type==='broadcast') window.sent.push(msg.data)
        send(raw)
      }
    })
    async function clickLabel(scope,label) {
      await page.$eval(scope, (root,text) => {
        const button = [...root.querySelectorAll('button')].find(b=>b.textContent.includes(text))
        if (!button || button.disabled) throw Error('cannot click: '+text)
        button.click()
      },label)
      await wait(100)
    }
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
    assert(before>0)
    const share = await page.evaluate(() => window.sent.find(m=>m.type==='screen-share-start').share)
    assert(share)
    await clickLabel('.fs-stage','撤销')
    assert.equal(await ink(full),0)
    assert.equal(await ink(tile),0)
    await clickLabel('.fs-stage','激光笔')
    await draw(full,.45)
    assert.equal(await ink(full),0)
    await page.waitForSelector('.fs-stage .laser')
    await page.waitForSelector('.fs-stage .laser',{hidden:true,timeout:3000})
    await clickLabel('.fs-stage','聚焦框')
    const rect = await (await page.$(full)).boundingBox()
    await page.mouse.move(rect.x+rect.width*.4,rect.y+rect.height*.4)
    await page.mouse.down()
    await page.mouse.move(rect.x+rect.width*.6,rect.y+rect.height*.6,{steps:8})
    await page.mouse.up()
    await page.waitForSelector('.fs-stage .focus-box')
    const focus = await page.evaluate(() => window.sent.filter(m=>m.type==='anno-focus').pop())
    assert(Math.abs(focus.x-.4)<.01 && Math.abs(focus.w-.2)<.01)
    await page.evaluate(share => {
      for(let i=0;i<3;i++) window.__sfu.onMessage('other',{share,rev:0,type:'anno-feedback',width:1440,height:900})
    },share)
    assert.match(await page.$eval('.fs-title',el=>el.textContent),/1 人看不清.*1440×900/)
    await clickLabel('.fs-stage','完成')
    await page.click('.fs-actions [aria-label="放大"]')
    await wait(200)
    assert.match(await page.$eval('.fs-stage video',el=>el.style.transform),/scale\(1.5\)/)
    await clickLabel('.fs-actions','固定画面')
    await page.waitForSelector('.fs-stage .still',{visible:true})
    const count = await page.evaluate(()=>window.sent.length)
    await clickLabel('.fs-actions','仅本机批注')
    await draw(full,.45)
    assert(await ink(full)>0)
    assert.equal(await ink(tile),0)
    assert.equal(await page.evaluate(()=>window.sent.length),count)
    await clickLabel('.fs-actions','回到直播')
    await page.waitForSelector('.fs-stage .still',{hidden:true})
    assert.equal(await ink(full),0)
    assert.equal(await page.$eval('.fs-actions [aria-pressed]',b=>b.getAttribute('aria-pressed')),'false')
    await clickLabel('.fs-actions','批注')
    await page.click('.fs-actions [aria-label="恢复原始尺寸"]')
    await page.evaluate(share => {
      for (const [from,y] of [['guest',.25],['other',.6]]) {
        const send = data=>window.__sfu.onMessage(from,{...data,share,rev:0,id:from+'-1'})
        send({type:'anno-start',color:'#2563eb'})
        send({type:'anno-points',points:[[.3,y],[.7,y]]})
        send({type:'anno-end'})
      }
    },share)
    const both=await ink(full)
    assert(both>0)
    await page.select('.fs-stage select','guest')
    assert((await ink(full))>0 && (await ink(full))<both)
    await page.select('.fs-stage select','guest')
    assert((await ink(full))>0)
    await clickLabel('.fs-stage','清除')
    await page.evaluate(share=>{
      const send=data=>window.__sfu.onMessage('other',{...data,share,rev:0,id:'other-1'})
      send({type:'anno-start',color:'#2563eb'})
      send({type:'anno-points',points:[[.3,.3],[.7,.3]]})
      send({type:'anno-end'})
    },share)
    assert.equal(await ink(full),0)
    await clickLabel('.fs-actions','退出全屏')
    await page.click('[data-testid=share-btn]')
    await page.waitForSelector('.tile.screen',{hidden:true})
    // Simulate delayed remote video after the catch-up packet, then check
    // a portrait touch gesture and actual receiver dimensions.
    await page.setViewport({width:320,height:568})
    // Override actual computed pixel sizes, not just the root rem size.
    const bigText=await page.addStyleTag({content:`
      .share-badge{font-size:22px!important}
      .tag-name,.anno-tool{font-size:24px!important}
      .fs-act,.share-label,.snap-btn,.sq-btn{font-size:26px!important}`})
    async function checkButtons(selector) {
      assert.deepEqual(await page.$$eval(selector,buttons=>buttons.filter(b=>{
        const {x,y,width,height}=b.getBoundingClientRect()
        return width<44 || height<44 || x<0 || x+width>innerWidth || !b.contains(document.elementFromPoint(x+width/2,y+height/2))
      }).map(b=>b.getAttribute('aria-label')||b.textContent)),[])
    }
    await page.evaluate(() => {
      const s = window.__sfu
      s.onPeerJoined({id:'other',name:'主讲',participantId:2})
      s.onMessage('other',{type:'screen-share-start',share:'remote-one',snapshot:{rev:2,
        strokes:[{owner:'other',id:'other-z',color:'#2563eb',points:[[.2,.25],[.8,.25]],done:true}]}})
    })
    await page.waitForSelector(tile)
    await page.evaluate(async () => {
      window.remoteFixture = await navigator.mediaDevices.getDisplayMedia()
      window.__sfu.onRemoteStream('other',window.remoteFixture)
    })
    await page.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth)
    await wait(200)
    assert(await ink(tile)>0)
    await checkButtons('.tile.screen .fs-btn')
    await page.click('[aria-label="全屏观看共享画面"]')
    await page.waitForFunction(() => document.querySelector('.fs-overlay video')?.videoWidth)
    await wait(200)
    assert(await ink(full)>0)
    await checkButtons('.fs-actions button')
    await clickLabel('.fs-actions','批注')
    await page.$eval('.fs-stage .anno-tools',el=>{el.scrollLeft=el.scrollWidth})
    await checkButtons('.fs-stage .anno-tool.strong')
    await page.click('.fs-stage .anno-tool.strong')
    await bigText.evaluate(el=>el.remove())
    await page.setViewport({width:375,height:812})
    await wait(100)
    await clickLabel('.fs-actions','看不清')
    const report = await page.evaluate(()=>window.sent.filter(m=>m.type==='anno-feedback').pop())
    assert.deepEqual([report.share,report.rev,report.width,report.height],['remote-one',2,1920,1080])
    async function checkTargets(width,height) {
      await page.setViewport({width,height})
      await wait(150)
      const result = await page.evaluate(async () => {
        const {frameCanvas} = await import('/src/notebook/capture.js')
        const video = document.querySelector('.fs-stage video')
        const {left,top,width,height} = video.getBoundingClientRect()
        const ratio = Math.min(width/video.videoWidth,height/video.videoHeight)
        const w = ratio*video.videoWidth,h = ratio*video.videoHeight
        const capture = () => frameCanvas(video).toDataURL()
        const first = capture()
        let max = 0
        for (const y of [.15,.85]) for (const x of [.05,.3,.5,.7,.95]) {
          window.__sfu.onMessage('other',{type:'anno-laser',share:'remote-one',rev:2,x,y})
          await new Promise(requestAnimationFrame)
          const dot = document.querySelector('.fs-stage .laser').getBoundingClientRect()
          const dx = dot.left+dot.width/2 - (left+(width-w)/2+x*w)
          const dy = dot.top+dot.height/2 - (top+(height-h)/2+y*h)
          max = Math.max(max,Math.hypot(dx,dy)/Math.min(w,h))
        }
        return {source:[video.videoWidth,video.videoHeight],max,identical:capture()===first}
      })
      console.log('Ten targets', width,height,result)
      assert(result.max<=.01)
      assert(result.identical,'laser must not change a screenshot')
    }
    await checkTargets(812,375)
    await checkTargets(375,812)
    await page.evaluate(() => {
      const c = window.__flowShareCanvas
      c.width=2560
      c.height=1600
      const ctx=c.getContext('2d')
      ctx.fillStyle='#fff'
      ctx.fillRect(0,0,c.width,c.height)
      ctx.fillStyle='#111'
      ctx.font='20px monospace'
      for(let i=1;i<=72;i++)ctx.fillText(i+'   const test'+i+' = '+i,30,22*i)
      window.__flowShareTrack.requestFrame()
    })
    await page.waitForFunction(()=>document.querySelector('.fs-stage video')?.videoWidth===2560)
    await checkTargets(812,375)
    await checkTargets(375,812)
    const cdp = await page.createCDPSession()
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2})
    const touch = (type,coords) => cdp.send('Input.dispatchTouchEvent',{type,
      touchPoints: coords.map((x,id)=>({x,y:320,id}))})
    await touch('touchStart',[150,225])
    await touch('touchMove',[100,275])
    await touch('touchEnd',[])
    await wait(200)
    assert((await page.$eval('.fs-stage video',el=>new DOMMatrix(getComputedStyle(el).transform).a))>1.8)
    await clickLabel('.fs-actions','固定画面')
    await page.waitForSelector('.fs-stage .still',{visible:true})
    await page.evaluate(() => {
      const c = window.__flowShareCanvas
      const ctx = c.getContext('2d')
      ctx.fillStyle='#111'
      ctx.fillRect(0,0,c.width,c.height)
      window.__flowShareTrack.requestFrame()
    })
    await page.waitForFunction(() => {
      const video = document.querySelector('.fs-stage video')
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(video,0,0)
      return ctx.getImageData(0,0,1,1).data[0]<40
    })
    assert(await page.$eval('.still',c=>c.getContext('2d').getImageData(0,0,1,1).data[0]>230))
    const resume=Date.now()
    await clickLabel('.fs-actions','回到直播')
    await page.waitForSelector('.fs-stage .still',{hidden:true})
    assert(Date.now()-resume<2000)
    assert.equal(await page.$eval('.still',c=>c.width*c.height),0)
    assert.equal(await ink(full),0)
    await clickLabel('.fs-actions','批注')
    await clickLabel('.fs-stage','显示固定前笔迹')
    assert(await ink(full)>0)
    await clickLabel('.fs-actions','固定画面')
    await page.evaluate(() => {
      window.__sfu.onMessage('other',{type:'screen-share-stop',share:'remote-one',rev:2})
      window.remoteFixture.getTracks().forEach(t=>t.stop())
    })
    await page.waitForSelector('.fs-overlay',{hidden:true})
    assert.deepEqual(errors, [])
    console.log('PASS: zoom, freeze, private ink, undo, laser, focus, feedback, visibility, stale strokes')
  } finally {
    await browser?.close()
    await server.close()
  }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
