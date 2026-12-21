// Start a disposable Spring instance with SFU_BASE_URL pointing at the
// unused loopback port FLOW_TEST_GATE. Browser signaling goes to the real SFU.
const http=require('node:http')
const assert=require('node:assert/strict')
const {once}=require('node:events')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const closeBrowser=require('./close-browser.cjs')
const {account,api,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
const old=new URL(process.env.FLOW_LEGACY_URL)
const gate=Number(process.env.FLOW_TEST_GATE), port=Number(process.env.FLOW_TEST_SFU)
assert(process.env.FLOW_INTEGRATION_URL && old.hostname==='127.0.0.1')
for(const p of [gate,port])assert(Number.isInteger(p)&&p>1024&&p<=65535)
assert.notEqual(gate,port)
const wait=ms=>new Promise(r=>setTimeout(r,ms))
let blocked=false,denied=0
const server=http.createServer((req,res)=>{
  if(blocked && req.method==='POST' && req.url.endsWith('/grant')){
    denied++
    req.resume()
    res.writeHead(503).end()
    return
  }
  const upstream=http.request({hostname:'127.0.0.1',port,method:req.method,path:req.url,
    headers:req.headers},response=>{
    res.writeHead(response.statusCode,response.headers)
    response.pipe(res)
  })
  upstream.on('error',()=>res.writeHead(502).end())
  req.pipe(upstream)
})
async function run(){
  server.listen(gate,'127.0.0.1')
  await once(server,'listening')
  const [host,member]=await Promise.all(['Leader','Talker'].map(account))
  const {roomId}=await api('/meeting/create',{token:host.token,data:{roomName:'Grant retry'}})
  const path='/meeting/'+roomId
  const applied=async()=> (await api(path+'/floor',{token:host.token})).mediaApplied
  const pause=enabled=>api(path+'/governance',{token:host.token,data:{action:'pause',enabled}})
  const browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio']})
  try{
    const {page:a}=await browserPage(browser,host)
    const {page:b}=await browserPage(browser,member)
    await a.goto(new URL(path,base).href)
    await waitJoined(a)
    await b.goto(new URL(path,old).href)
    await waitJoined(b)
    const mic='button[aria-label="麦克风"]'
    const received=()=>a.evaluate(async()=>[...(await window.__sfu.pc.getStats()).values()]
      .filter(r=>r.kind==='audio'&&r.type==='inbound-rtp').reduce((n,r)=>n+r.packetsReceived,0))
    for(let trial=1;trial<=20;trial++){
      await b.click(mic)
      await b.waitForSelector(mic+'[aria-pressed=true]')
      let packets=await received()
      for(let i=0;i<40 && (await received())<=packets+5;i++)await wait(150)
      assert(await received()>packets+5,'no live microphone before pause')
      assert(await applied())
      blocked=true
      const last=denied
      await pause(true)
      assert(denied>last)
      assert.equal(await applied(),false,'must show pending while SFU control is down')
      await wait(1000)
      const start=performance.now()
      blocked=false
      while(!await applied() && performance.now()-start<15000)await wait(200)
      const ms=Math.round(performance.now()-start)
      assert(await applied())
      await wait(400)
      const stopped=await received()
      await wait(850)
      assert.equal(await received(),stopped,'audio still forwarded after confirmed pause')
      await pause(false)
      await wait(850)
      assert.equal(await received(),stopped,'release republished an old microphone')
      await b.click(mic)
      await b.waitForSelector(mic+'[aria-pressed=false]')
      console.log(JSON.stringify({trial,ms,rejected:denied-last}))
    }
  }finally{await closeBrowser(browser)}
}
run().catch(e=>{console.error(e.name,e.message.slice(0,155),e.stack.split('\n').filter(x=>x.includes('control-retry.cjs')));process.exitCode=1}).finally(()=>server.close())
