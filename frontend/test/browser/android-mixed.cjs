// Only for a disposable debug APK built for an isolated emulator with its
// own test CA and loopback backend. Never connects to a production origin.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {once}=require('node:events')
const {account,api,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
const closeBrowser=require('./close-browser.cjs')
const old=new URL(process.env.FLOW_LEGACY_URL)
const app=new URL(process.env.FLOW_EMULATOR_ORIGIN)
assert(process.env.FLOW_INTEGRATION_URL && old.hostname==='127.0.0.1')
assert(app.hostname==='10.0.2.2' && app.protocol==='https:' && app.port)
const wait=ms=>new Promise(r=>setTimeout(r,ms))

async function connect(){
  const port=Number(process.env.FLOW_EMULATOR_CDP)
  assert(Number.isInteger(port)&&port>1024&&port<=65535)
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()
  const target=pages.find(p=>p.type==='page' && p.url.startsWith(app.origin+'/'))
  assert(target,'no matching test WebView')
  const url=new URL(target.webSocketDebuggerUrl)
  assert(['localhost','127.0.0.1'].includes(url.hostname)&&Number(url.port)===port)
  const ws=new WebSocket('ws://127.0.0.1:'+port+url.pathname)
  await once(ws,'open')
  let id=0
  const requests=new Map()
  ws.onmessage=({data})=>{
    const reply=JSON.parse(data)
    requests.get(reply.id)?.(reply)
  }
  function command(method,params){
    return new Promise((resolve,reject)=>{
      const key=++id
      const timer=setTimeout(()=>{requests.delete(key);reject(Error(method+' timeout'))},60000)
      requests.set(key,reply=>{
        clearTimeout(timer)
        requests.delete(key)
        if(reply.error||reply.result?.exceptionDetails)reject(Error(method+' failed'))
        else resolve(reply.result)
      })
      ws.send(JSON.stringify({id:key,method,params}))
    })
  }
  const evaluate=async expression=>(await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result.value
  async function until(expression,label){
    const start=performance.now()
    do{
      if(await evaluate(expression).catch(()=>false))return
      await wait(300)
    }while(performance.now()-start<90000)
    throw Error('WebView timeout '+label+' on '+await evaluate('location.pathname'))
  }
  return {close:()=>ws.close(),evaluate,until,navigate:path=>command('Page.navigate',{url:app.origin+path})}
}

async function run(){
  const android=await connect()
  let browser
  try{
    assert(await android.evaluate("navigator.userAgent.includes('FlowPack/')"))
    const [owner,listener,legacy]=await Promise.all(['Teacher','Mobile','Earlier'].map(account))
    const {roomId}=await api('/meeting/create',{token:owner.token,data:{roomName:'Mixed versions'}})
    const path='/meeting/'+roomId
    const data=Object.fromEntries(['token','userId','username','displayName','role'].map(k=>[k,listener[k]]))
    await android.evaluate('Object.entries('+JSON.stringify(data)+').forEach(([k,v])=>localStorage.setItem(k,String(v)))')
    await android.navigate('/meeting/guest?room='+roomId)
    await android.until("document.querySelector('h1')?.innerText.includes('访客入会')",'guest entry')
    await android.navigate('/meeting/companion')
    await android.until("document.querySelector('.companion input')",'companion entry')
    console.log('PASS packaged guest and companion routes')
    browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio']})
    const {page:a}=await browserPage(browser,owner)
    await a.evaluateOnNewDocument(()=>{
      navigator.mediaDevices.getDisplayMedia=async()=>{
        const c=document.createElement('canvas'),ctx=c.getContext('2d')
        const stream=c.captureStream(5)
        const timer=setInterval(()=>{
          if(!stream.active)return clearInterval(timer)
          ctx.fillRect(0,0,300,150)
          ctx.fillStyle='#fff'
          ctx.fillText(String(performance.now()),5,40)
          ctx.fillStyle='#111'
        },200)
        return stream
      }
    })
    await a.goto(new URL(path,base).href)
    await waitJoined(a)
    await a.click('[data-testid=share-btn]')
    await a.waitForSelector('.tile.screen video')
    await android.navigate(path)
    await android.until("window.__sfu?.pc?.connectionState==='connected'",'media')
    const frames="document.querySelector('.tile.screen video')?.getVideoPlaybackQuality().totalVideoFrames"
    await android.until(frames+'>0','first frame')
    const before=await android.evaluate(frames)
    const {page:b}=await browserPage(browser,legacy)
    await b.goto(new URL(path,old).href)
    await waitJoined(b)
    await b.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth)
    await android.until(frames+'>'+Number(before+4),'continued sharing')
    const panel=await api(path+'/governance',{token:owner.token})
    assert.equal(panel.members.length,3)
    assert(await a.evaluate(()=>window.__sfu.videoSender?.track?.readyState==='live'))
    console.log('PASS three seats, old web joined, Android WebView continued decoding')
    await a.click('.leave-btn.danger')
    await a.waitForSelector('.fb-actions .fb-btn.danger',{visible:true})
    await a.click('.fb-actions .fb-btn.danger')
    await android.until("location.pathname==='/'",'host ended room')
    await b.waitForFunction(()=>location.pathname==='/')
    console.log('PASS host ended, WebView and legacy browser returned home')
  }finally{
    android.close()
    await closeBrowser(browser)
  }
}
run().catch(e=>{console.error(e.name,e.message.slice(0,120),e.stack.split('\n').filter(x=>x.includes('android-mixed.cjs')));process.exitCode=1})
