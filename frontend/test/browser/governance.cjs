// Run under frontend/. Mock API routes and signaling, real Vue, Chrome and ICE.
const assert = require('node:assert/strict')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const fixture = require('./fixture-socket.cjs')
async function run() {
  const {createServer} = await import('vite')
  const app = await createServer({server:{host:'127.0.0.1',port:0}})
  let browser
  try {
    await app.listen()
    const base = 'http://127.0.0.1:'+app.httpServer.address().port
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args: ['--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']
    })
    const page = await browser.newPage()
    const errors=[]
    const panel = {host:true,moderator:true,synced:false,paused:true,requests:[{userId:12,name:'学生'}],members:[]}
    let approved = false, attempt = 0, guest = false
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewport({width:1360,height:840})
    await fixture(page)
    await page.setRequestInterception(true)
    page.on('request',req=>{
      const path = new URL(req.url()).pathname
      const ok = data => req.respond({contentType:'application/json',body:JSON.stringify({code:200,data})})
      if (path === '/api/guest/redeem') {
        guest = true
        return ok({userId:12,username:'visitor',role:'GUEST',token:'guest-fixture',displayName:'访客 · 张'})
      }
      if (path.endsWith('/governance')) {
        if (req.method()==='POST') {
          const cmd=JSON.parse(req.postData())
          assert.equal(cmd.action,'approve')
          assert.equal(cmd.target,12)
          panel.requests=[]
        }
        return ok(panel)
      }
      if (path.includes('/room/')) return ok({roomId:'123456789',roomName:'答辩',status:1,hostId:1,mode:'open'})
      if (path.endsWith('/join')) {
        if (guest) {
          assert.equal(req.headers().authorization,'Bearer guest-fixture')
          attempt++
          if (!approved) return req.respond({status:428,contentType:'application/json',body:JSON.stringify({code:428,message:'等候'})})
        }
        return ok({joinToken:'test',participantId:guest?2:1,displayName:'Test'})
      }
      if (path.endsWith('/lobby')) return ok(approved?'APPROVED':'WAITING')
      if (path.endsWith('/floor')) return ok({mode:'open',you:{host:!guest},hands:[],screenRequests:[],mediaApplied:true})
      if (path.endsWith('/ice')) return ok({iceServers:[]})
      if (path.startsWith('/api/') || path==='/sfu/health') return ok([])
      return req.continue()
    })
    await page.goto(base+'/meeting/123456789')
    await page.waitForSelector('.lobby-alert',{visible:true})
    await page.waitForSelector('.sync-alert',{visible:true})
    await page.click('.lobby-alert')
    await page.waitForSelector('.governance .person button',{visible:true})
    await page.waitForSelector('.governance [role=status]',{visible:true})
    assert(!await page.$eval('.governance',el=>el.innerText.includes('成员无法发言')))
    panel.synced=true
    await new Promise(r=>setTimeout(r,380))
    await page.click('.governance .person button')
    await page.waitForSelector('.governance .person',{hidden:true})
    assert.deepEqual(panel.requests,[])
    await page.waitForFunction(()=>document.querySelector('.governance')?.innerText.includes('成员无法发言'))
    assert.equal(await page.$('.governance [role=status]'),null)
    await page.goto(base+'/meeting/guest?room=123456789#one-time-test')
    await page.waitForSelector('input[autofocus]')
    await page.type('input[autofocus]','张')
    await page.click('form button')
    await page.waitForSelector('.mp-btn-primary',{visible:true})
    await page.click('.mp-btn-primary')
    await page.waitForSelector('[aria-labelledby=lobby-title][open]',{visible:true})
    assert.equal(attempt,1)
    assert.equal(await page.evaluate(()=>!!window.__sfu),false)
    approved = true
    await page.waitForSelector('[data-testid=conn-chip].connected')
    assert.equal(attempt,2)
    assert.equal(await page.evaluate(()=>localStorage.getItem('token')),'fixture')
    assert.deepEqual(errors,[])
    console.log('PASS: approval banner + guest session, wait before seat, preserved local login')
  } finally {
    await require('./close-browser.cjs')(browser)
    await app.close()
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
