// npm run build && node test/browser/surf.cjs [dist directory]
// Serve only the local build. No API, real account, or persistent browser data.
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { readFile } = require('node:fs/promises')
const path = require('node:path')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const dir = path.resolve(process.argv[2] || path.join(__dirname, '../../dist'))
const delay = ms => new Promise(resolve => setTimeout(resolve,ms))

async function main(){
  let disconnected=false
  const server = createServer(async(req,res)=>{
    // Emulating offline on the tab alone can leave the worker online.
    if(disconnected){req.socket.destroy();return}
    const url = new URL(req.url,'http://localhost')
    const file = ['/', '/admin', '/history', '/client-only'].includes(url.pathname) ? '/index.html' : url.pathname
    if(file==='/upstream'){res.writeHead(500);res.end('Server error');return}
    if(file==='/api/meeting/mine'){res.writeHead(500);res.end('{}');return}
    if(file.startsWith('/api/')) {res.writeHead(503);res.end();return}
    try {
      const data = await readFile(path.join(dir,file))
      const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png'}
      res.setHeader('Content-Type',types[path.extname(file)] || 'application/octet-stream')
      res.end(data)
    } catch {res.writeHead(404);res.end()}
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const origin='http://127.0.0.1:'+server.address().port
  let browser
  try {
    browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
    const p=await browser.newPage()
    p.setDefaultTimeout(6500)
    const errors=[]
    p.on('pageerror',e=>errors.push(e.message))
    const active=()=>p.evaluate(()=>document.activeElement.tagName)
    const state=()=>p.evaluate(()=>document.body.className)
    const key=k=>p.keyboard.press(k)
    await p.setViewport({width:1366,height:768})
    await p.goto(origin)
    await p.waitForSelector('.home')
    await p.waitForFunction(async()=>!!navigator.serviceWorker.controller && !!(await caches.match('/surf.html')))
    const expectPage=async(title,path)=>{
      await p.waitForSelector('#signal')
      assert.equal(await p.$eval('h1',el=>el.innerText),title)
      assert.equal(new URL(p.url()).pathname,path)
      assert(await p.evaluate(()=>document.querySelector('nav').hidden && document.querySelector('select').hidden))
    }
    for(const [path,status,title] of [['/upstream',500,'服务出了点问题'],['/missing',404,'找不到这个页面']]){
      const response=await p.goto(origin+path+'?preview=403')
      assert.equal(response.status(),status)
      await expectPage(title,path)
    }
    await p.evaluate(()=>localStorage.setItem('token','fixture'))
    for(const [path,title] of [['/admin','没有访问权限'],['/history','服务出了点问题'],['/client-only','找不到这个页面']]){
      await p.goto(origin+path)
      await expectPage(title,path)
    }
    await p.evaluate(()=>localStorage.clear())
    await p.goto(origin)
    await p.waitForSelector('input[data-testid="room-id-input"]')
    disconnected=true
    await p.setOfflineMode(true)
    await expectPage('网络已断开','/')
    disconnected=false
    await p.setOfflineMode(false)
    await p.click('#retry')
    await p.waitForSelector('input[data-testid="room-id-input"]')
    disconnected=true
    await p.setOfflineMode(true)
    await expectPage('网络已断开','/')
    await p.goto(origin+'/never-visited')
    await expectPage('网络已断开','/never-visited')
    console.log('PASS HTTP status, client 403/404/500, offline home, retry and deep links')
    await p.evaluateOnNewDocument(()=>{
      const BrowserAudio = window.AudioContext
      window.AudioContext = class extends BrowserAudio {
        constructor(opts) { super(opts); window.playback=this; window.attacks=[] }
        createDynamicsCompressor() {
          const output=super.createDynamicsCompressor()
          this.meter=this.createAnalyser()
          output.connect(this.meter)
          return output
        }
        async decodeAudioData(data) {
          // The offline sample bank is loaded in MIDI key order.
          this.decoded=(this.decoded||0)+1
          const key=24+this.decoded*3
          const buffer=await super.decodeAudioData(data)
          buffer.key=key
          return buffer
        }
        createBufferSource() {
          const node=super.createBufferSource()
          const start=node.start.bind(node)
          node.start=(at,offset)=>{
            window.attacks.push([at,node.buffer.duration,node.playbackRate.value,offset,node.buffer.key])
            start(at,offset)
          }
          return node
        }
      }
    })
    await p.reload()
    await p.waitForSelector('#signal')
    assert.equal(await p.evaluate(async()=>{try{return (await fetch('/api/health')).ok}catch{return false}}),false)
    assert.equal(await p.$eval('h1',el=>el.innerText),'网络已断开')
    console.log('PASS offline navigation, reload and uncached API')
    assert.equal(await state(),'')
    const original=await p.$eval('#number',el=>el.getBoundingClientRect().height)
    await p.mouse.click(430,552,{clickCount:2})
    assert.equal(await state(),'')
    await p.click('#theme')
    assert.equal(await active(),'BODY')
    const track=()=>p.$eval('#track',el=>el.textContent)
    const footer=()=>p.$eval('.hud',el=>el.innerText.trim())
    assert.equal(await footer(),await track())
    assert.equal(await p.$('.hud kbd, .hud [title], #touchSound, #touchNext'),null)
    assert(await p.evaluate(()=>!window.playback || (!attacks.length && playback.state==='suspended')))
    await p.keyboard.down('Space')
    assert.match(await state(),/pressed/)
    await delay(850)
    assert.match(await state(),/audible/)
    await p.waitForFunction(()=>window.attacks.length>=2)
    assert(await p.evaluate(()=>attacks.every(([t,len,rate,offset])=>t>=0 && len>2 && rate>.94 && rate<1.06 && offset>=0 && offset<.05)))
    assert((await p.$eval('#number',el=>el.getBoundingClientRect().height)) < original*.55)
    assert(await p.evaluate(()=>['h1','#detail','#retry','.links .home'].every(selector=>{
      const node=document.querySelector(selector)
      const box=node.getBoundingClientRect()
      return box.height>0 && getComputedStyle(node).visibility==='visible' &&
        (!node.matches('button,a') || document.elementFromPoint(box.x+box.width/2,box.y+box.height/2).closest(selector))
    })))
    await p.keyboard.up('Space')
    assert.match(await state(),/riding/)
    await key('Space')
    const titles=new Set()
    for(let i=0;i<3;i++){
      const current=await track()
      titles.add(current)
      assert.equal(await footer(),current)
      if(i<2) {
        await key('KeyN')
        await p.waitForFunction(prev=>document.querySelector('#track').textContent!==prev,{},current)
        assert.equal(await p.$eval('.title',el=>Number(el.style.opacity)),0)
        await p.waitForFunction(()=>Number(document.querySelector('.title').style.opacity)===1)
        await delay(2150)
      }
    }
    assert.equal(titles.size,3)
    await key('KeyM')
    assert.match(await state(),/audible/)
    const waitForSound=()=>p.waitForFunction(()=>{
      const samples=new Float32Array(playback.meter.fftSize)
      playback.meter.getFloatTimeDomainData(samples)
      return playback.state==='running' && samples.some(n=>Math.abs(n)>.002)
    })
    await key('Escape')
    await p.waitForFunction(()=>playback.state==='closed')
    for(let i=0;i<2;i++) {
      await key('Space')
      await waitForSound()
      await key('Escape')
      await p.waitForFunction(()=>playback.state==='closed')
    }
    console.log('PASS piano output measured after repeated Esc and Space')
    assert.equal(await state(),'')
    await delay(720)
    assert(Math.abs((await p.$eval('#number',el=>el.getBoundingClientRect().height))-original)<1)
    assert.equal(await p.evaluate(()=>document.querySelector('canvas').tabIndex),-1)
    assert.equal(await p.evaluate(()=>document.querySelector(':focus-visible')===null),true)
    await p.focus('#theme')
    await key('Space')
    assert.doesNotMatch(await state(),/riding/)
    await p.mouse.click(430,552)
    assert.equal(await active(),'BODY')
    await p.keyboard.down('Space')
    const other=await browser.newPage()
    await other.bringToFront()
    await delay(120)
    await p.bringToFront()
    await p.keyboard.up('Space')
    assert.match(await state(),/paused/)
    await p.waitForFunction(()=>playback.state==='suspended')
    assert.doesNotMatch(await state(),/pressed/)
    await key('Space')
    assert.doesNotMatch(await state(),/paused/)
    await p.waitForFunction(()=>playback.state==='running')
    await key('KeyP')
    assert.match(await state(),/paused/)
    await key('Escape')
    assert.equal(await active(),'BODY')
    assert.equal(await state(),'')
    console.log('PASS keyboard-only controls, recovery actions, audio, focus, Esc, blur and resume')
    // The slash command works both before starting and during a ride.
    // Cancel, invalid input and toggling must never leave Space in a field.
    await p.goto(origin+'/surf.html?piece=chopin')
    await p.waitForSelector('#signal')
    const command=async()=>{
      await p.keyboard.type('/cheat')
      assert.equal(await p.$eval('#commandInput',el=>el.value),'/cheat')
      await key('Enter')
      assert.equal(await active(),'BODY')
    }
    await key('Slash')
    assert(await p.evaluate(()=>{
      const input=document.querySelector('#commandInput')
      const form=getComputedStyle(input.form)
      return form.borderWidth==='0px' && form.boxShadow==='none' &&
        getComputedStyle(input).borderWidth==='0px' && getComputedStyle(document.querySelector('#cursor')).animationName==='blink'
    }))
    await p.keyboard.type('mpn')
    assert.equal(await active(),'INPUT')
    await key('Enter')
    assert.equal(await p.$eval('#commandInput',el=>el.getAttribute('aria-invalid')),'true')
    await key('Escape')
    assert.equal(await state(),'')
    await p.keyboard.type('/contr')
    await key('Enter')
    assert.equal(await footer(),'贡献者 · rainhuang')
    assert.equal(await active(),'BODY')
    await command()
    const hint=()=>p.$eval('#reply',el=>el.textContent)
    assert.match(await hint(),/随波/)
    await key('Space')
    for(const ms of [75,330,45,55,400,60]){
      await p.keyboard.down('Space')
      await delay(ms)
      await p.keyboard.up('Space')
      await delay(80)
    }
    await p.waitForFunction(()=>window.attacks.length>=13)
    assert(await p.evaluate(()=>{
      const notes=pianoScores.find(s=>s.id==='chopin').notes
      return attacks.every(([, ,rate,,sample],i)=>Math.abs(sample+12*Math.log2(rate)-notes[i][1])<.001)
    }),'free play must include every key of the original score in order')
    await key('Slash')
    assert.match(await state(),/paused/)
    await key('Escape')
    assert.doesNotMatch(await state(),/paused/)
    assert.equal(await active(),'BODY')
    await command()
    assert.doesNotMatch(await hint(),/随波/)
    assert.doesNotMatch(await state(),/paused/)
    await key('KeyP')
    await command()
    assert.match(await state(),/paused/)
    await key('Space')
    assert.doesNotMatch(await state(),/paused/)
    await key('Escape')
    console.log('PASS offline slash command, free play, re-entry and focus restoration')
    await p.setViewport({width:390,height:844,deviceScaleFactor:2,hasTouch:true,isMobile:true})
    await p.reload()
    await p.waitForSelector('#signal')
    await p.tap('#theme')
    assert.doesNotMatch(await state(),/riding/)
    await p.touchscreen.touchStart(183,548)
    await delay(420)
    assert.match(await state(),/pressed/)
    await p.touchscreen.touchMove(207,413)
    await p.touchscreen.touchEnd()
    assert.doesNotMatch(await state(),/pressed/)
    assert.match(await state(),/riding/)
    await waitForSound()
    await p.tap('#touchPause')
    assert.match(await state(),/paused/)
    await p.touchscreen.tap(183,548)
    assert.doesNotMatch(await state(),/paused/)
    const box=await (await p.$('.title')).boundingBox()
    await p.touchscreen.touchStart(box.x+20,box.y+20)
    await delay(560)
    await p.touchscreen.touchEnd()
    assert.equal(await active(),'INPUT')
    await p.keyboard.type('cheat')
    await key('Enter')
    assert.match(await hint(),/随波/)
    await p.tap('#touchExit')
    assert.doesNotMatch(await state(),/riding/)
    await p.touchscreen.tap(183,548)
    assert.match(await state(),/riding/)
    await waitForSound()
    assert.equal(await active(),'BODY')
    for(const [width,height] of [[320,568],[844,390],[739,834],[1920,1080]]){
      await p.setViewport({width,height})
      await p.waitForFunction(()=>document.querySelector('#signal').clientWidth===innerWidth)
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight))
    }
    assert.deepEqual(errors,[])
    console.log('PASS touch hold, tap, pause, terminal, audio on re-entry, small phone, landscape, reference viewport, desktop')
  } finally {
    if(browser)await browser.close()
    server.close()
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
