const closeBrowser=require('./close-browser.cjs')
// Loopback stack only. Requires registration, FLOW_GUESTS_ENABLED and a disposable DB.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {account,api,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
assert(process.env.FLOW_INTEGRATION_URL)
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function test(){
  const [host,member]=await Promise.all([account('Host'),account('Member')])
  const {roomId}=await api('/meeting/create',{token:host.token,data:{roomName:'Quality',waitingRoom:true}})
  const browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio']})
  try{
    const {page:a}=await browserPage(browser,host)
    const {page:b}=await browserPage(browser,member)
    const c=await (await browser.createBrowserContext()).newPage()
    for(const page of [a,b,c])page.setDefaultTimeout(16000)
    const url=new URL('/meeting/'+roomId,base).href
    const path='/meeting/'+roomId
    const panel=()=>api(path+'/governance',{token:host.token})
    const act=(action,target,enabled)=>api(path+'/governance',{token:host.token,data:{action,target,enabled}})
    const approve=async p=>{
      await p.waitForSelector('dialog[open] #lobby-title')
      assert.equal(await p.evaluate(()=>!!window.__sfu?.pc),false)
      const state=await panel()
      assert.equal(state.requests.length,1)
      await act('approve',state.requests[0].userId)
      await waitJoined(p)
    }
    await a.goto(url)
    await waitJoined(a)
    await b.goto(url)
    await approve(b)
    assert.equal((await panel()).members.length,2)
    await act('guests',null,true)
    const pass=await api(path+'/guest-pass',{token:host.token,post:true})
    await c.goto(new URL('/meeting/guest?room='+roomId+'#'+pass,base).href)
    await c.waitForSelector('main form input')
    await c.type('main form input','试听')
    await c.click('main form button')
    await c.waitForSelector('.mp-btn-primary:enabled')
    await c.click('.mp-btn-primary')
    await approve(c)
    assert.equal((await panel()).members.length,3)
    console.log('PASS approval before seat, guest pass, independent WebRTC seats')
    const mic='button[aria-label="麦克风"]'
    await b.click(mic)
    await b.waitForSelector(mic+'[aria-pressed=true]')
    await a.waitForFunction(async ()=>[...(await window.__sfu.pc.getStats()).values()].some(r=>r.type==='inbound-rtp' && r.kind==='audio' && r.packetsReceived>2))
    await act('pause',null,true)
    await b.waitForFunction(()=>document.body.innerText.includes('主持人已暂停互动'))
    await b.waitForSelector(mic+'[aria-pressed=false]')
    await b.waitForFunction(()=>!window.__sfu.localStream?.getAudioTracks().some(t=>t.readyState==='live'))
    await act('pause',null,false)
    await b.waitForFunction(()=>!document.body.innerText.includes('主持人已暂停互动'))
    assert.equal(await b.$eval(mic,el=>el.getAttribute('aria-pressed')),'false')
    console.log('PASS pause while speaking, no automatic unmute')
    await act('guests',null,false)
    await c.waitForFunction(()=>!window.__sfu?.pc||window.__sfu.ws?.readyState!==1)
    await wait(500)
    const state=await panel()
    assert.equal(state.members.length,2)
    const pid=state.members.find(x=>x.userId===member.userId).id
    await act('transfer',pid)
    await b.waitForSelector('.leave-btn.danger',{visible:true})
    assert.equal((await panel()).host,false)
    async function press(page,label){
      await page.bringToFront()
      const button=await page.waitForFunction(text=>[...document.querySelectorAll('button')].find(b=>b.offsetWidth && b.textContent.trim()===text && !b.disabled),{},label)
      await button.click()
    }
    let source=b
    const count=process.env.FLOW_HANDOVER_MATRIX==='1'?40:1
    for(let i=0;i<count;i++){
      // read + answer each consume one of the 12 attempts per minute.
      // Keep the real rate limiter enabled, including on the wrong-code path.
      if(i)await wait(10500)
      await source.bringToFront()
      await source.click('[data-testid=settings-btn]')
      await wait(300)
      await press(source,'通用')
      await press(source,'连接其他设备')
      await source.waitForFunction(()=>/^\d{8}$/.test(document.querySelector('.devices strong')?.textContent))
      const code=await source.$eval('.devices strong',el=>el.textContent)
      const {page:phone}=await browserPage(browser,member)
      phone.setDefaultTimeout(20000)
      await phone.setViewport(i%2 ? {width:1360,height:840} : {width:390,height:844})
      await phone.goto(new URL('/meeting/companion',base).href)
      await phone.waitForSelector('input')
      await phone.type('input',code)
      await press(phone,'连接')
      await press(phone,'接管会议')
      await press(phone,'确认接管')
      await waitJoined(phone)
      await source.waitForFunction(()=>location.pathname==='/')
      assert.equal(await phone.evaluate(()=>!!window.__sfu.audioSender?.track),false)
      const latest=await api(path+'/governance',{token:member.token})
      assert.equal(latest.members.length,2)
      assert.equal(latest.members.find(x=>x.userId===member.userId).id,pid)
      assert.equal(latest.host,true)
      assert.equal(await phone.$eval('[aria-label="扬声器静音"]',el=>el.getAttribute('aria-pressed')),'true')
      console.log('PASS same-account handover preserves host, seat and mute',i+1,i%2?'desktop':'mobile')
      await source.browserContext().close()
      source=phone
    }
    const phone=source
    await phone.click('.leave-btn.danger')
    await phone.waitForSelector('.fb-btn.danger')
    await phone.click('.fb-btn.danger')
    await a.waitForFunction(()=>location.pathname==='/')
    console.log('PASS revoke guest, transfer host, end meeting')
  }finally{await closeBrowser(browser)}
}
test().catch(e=>{console.error(e.name,e.stack.split('\n').filter(x=>x.includes('quality-integration.cjs')));process.exitCode=1})
