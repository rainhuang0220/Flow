const closeBrowser=require('./close-browser.cjs')
// Disposable loopback stack only. Uses a second Vite instance at the baseline revision.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {account,api,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
assert(process.env.FLOW_INTEGRATION_URL && process.env.FLOW_LEGACY_URL)
const old=new URL(process.env.FLOW_LEGACY_URL)
assert.equal(old.hostname,'127.0.0.1')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const share='[data-testid=share-btn]'
const mic='button[aria-label="麦克风"]'

async function screen(page){
  await page.evaluateOnNewDocument(()=>{
    navigator.mediaDevices.getDisplayMedia=async()=>{
      const canvas=document.createElement('canvas')
      const ctx=canvas.getContext('2d')
      const stream=canvas.captureStream(5)
      const timer=setInterval(()=>{
        if(!stream.active){clearInterval(timer);return}
        ctx.fillStyle='#123'
        ctx.fillRect(0,0,300,150)
        ctx.fillStyle='#fff'
        ctx.fillText(String(performance.now()),5,40)
      },200)
      return stream
    }
  })
}
async function run(){
  const [owner,successor,reader,legacy]=await Promise.all(['Owner','Next','Reader','Legacy'].map(account))
  const {roomId}=await api('/meeting/create',{token:owner.token,data:{roomName:'Recovery'}})
  const url='/meeting/'+roomId
  const panel=who=>api(url+'/governance',{token:who.token})
  const act=(who,action,target,enabled)=>api(url+'/governance',{token:who.token,data:{action,target,enabled}})
  const browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio','--autoplay-policy=no-user-gesture-required']})
  try{
    async function enter(who,origin=base){
      const session=await browserPage(browser,who)
      const {page}=session
      page.setDefaultTimeout(30000)
      await screen(page)
      await page.goto(new URL(url,origin).href)
      await waitJoined(page)
      return session
    }
    const {page:a}=await enter(owner)
    const {page:b,frames:bf}=await enter(successor)
    const {page:c,frames:cf}=await enter(reader)
    await a.click(share)
    await b.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth)
    const {page:l}=await enter(legacy,old)
    await l.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth)
    await l.click(mic)
    async function incoming(page){
      return page.evaluate(async()=>[...(await window.__sfu.pc.getStats()).values()]
        .filter(x=>x.kind==='audio'&&x.type==='inbound-rtp').reduce((n,x)=>n+x.packetsReceived,0))
    }
    await b.waitForFunction(async()=>[...(await window.__sfu.pc.getStats()).values()].some(x=>x.kind==='audio'&&x.type==='inbound-rtp'&&x.packetsReceived>5))
    const members=(await panel(owner)).members
    const id=who=>members.find(m=>m.userId===who.userId).id
    assert.equal(members.length,4)
    const start=performance.now()
    await act(owner,'pause',null,true)
    await wait(500)
    const stopped=await incoming(b)
    await wait(1300)
    assert.equal(await incoming(b),stopped,'legacy mic still forwarded')
    await act(owner,'pause',null,false)
    await b.waitForFunction(()=>!document.body.innerText.includes('主持人已暂停互动'))
    await wait(450)
    const quiet=await incoming(b)
    await wait(1100)
    assert.equal(await incoming(b),quiet,'legacy microphone resumed without a user action')
    // The legacy page still considers itself live. Mute then explicitly
    // unmute to express fresh publication intent on this same connection.
    assert.equal(await l.$eval(mic,b=>b.getAttribute('aria-pressed')),'true')
    await l.click(mic)
    await l.waitForSelector(mic+'[aria-pressed=false]')
    await l.click(mic)
    await l.waitForSelector(mic+'[aria-pressed=true]')
    await b.waitForFunction(async n=>[...(await window.__sfu.pc.getStats()).values()]
      .filter(x=>x.kind==='audio'&&x.type==='inbound-rtp').reduce((a,x)=>a+x.packetsReceived,0)>n+5,{},quiet)
    console.log('PASS old client joined during sharing, remained silent until explicit unmute, scenario ms',Math.round(performance.now()-start))
    await act(owner,'ban',id(legacy))
    await l.waitForFunction(()=>window.__sfu?.ws?.readyState!==1)
    await l.browserContext().close()
    const broadcasts=frames=>frames.map(x=>JSON.parse(x)).filter(m=>m.type==='broadcast').map(m=>m.data)
    const initial=broadcasts(bf).findLast(d=>d.type==='screen-share-start')?.share
    assert(initial)
    const draw=(p,share,n)=>p.evaluate(({share,n})=>{
      const s=window.__sfu, key={share,rev:0,id:s.localPeerId+'-'+n}
      s.broadcast('anno-start',{...key,color:'#2563eb'})
      s.broadcast('anno-points',{...key,points:[[.3,.3],[.5,.6]]})
      s.broadcast('anno-end',key)
    },{share,n})
    await Promise.all([a,b,c].map((p,i)=>draw(p,initial,i)))
    await wait(350)
    assert.equal(broadcasts(cf).filter(x=>x.type==='anno-end'&&x.share===initial).length,2)
    const disconnected=performance.now()
    await c.evaluate(()=>{
      const s=window.__sfu
      window.original=s.localPeerId
      const renew=s.refreshTicket
      s.refreshTicket=async()=>{throw Error('offline')}
      window.restore=()=>{s.refreshTicket=renew;window.dispatchEvent(new Event('online'))}
      s.pc.close()
      s.ws.close()
    })
    await c.waitForSelector('[data-testid=conn-chip].reconnecting')
    cf.length=0
    await a.evaluate(share=>window.__sfu.broadcast('anno-clear',{share,rev:0}),initial)
    await wait(300)
    assert(broadcasts(bf).some(d=>d.type==='anno-clear'&&d.share===initial))
    await act(owner,'transfer',id(successor))
    await b.waitForSelector('.leave-btn.danger')
    await act(successor,'pause',null,true)
    await a.waitForFunction(()=>!window.__sfu.videoSender?.track)
    await act(successor,'pause',null,false)
    await a.waitForFunction(()=>!document.body.innerText.includes('主持人已暂停互动'))
    await b.click(share)
    await a.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth)
    await draw(a,initial,44)
    await b.evaluate(pid=>{
      const s=window.__sfu
      for(let i=1;i<=5;i++)s.sendChat({v:1,scope:'room',clientMessageId:'new-public-msg-00'+i,text:'recovery-'+i})
      s.sendChat({v:1,scope:'direct',recipientParticipantId:pid,clientMessageId:'private-msg-00001',text:'private-never-replay'})
    },id(owner))
    await wait(Math.max(0,20000-performance.now()+disconnected))
    await c.evaluate(()=>window.restore())
    await c.waitForFunction(()=>window.__sfu.localPeerId!==window.original)
    await waitJoined(c)
    await c.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth)
    await c.click('[data-testid=chat-btn]')
    await c.waitForFunction(()=>document.body.innerText.includes('recovery-5'))
    assert.deepEqual(await c.$$eval('.chat-text',els=>els.map(e=>e.textContent)),[1,2,3,4,5].map(i=>'recovery-'+i))
    assert(!cf.some(x=>x.includes('private-never-replay')))
    const current=broadcasts(cf).findLast(d=>d.type==='screen-share-start')
    assert(current?.share && current.share!==initial)
    assert.equal(current.snapshot?.strokes?.length||0,0)
    assert(!broadcasts(cf).some(x=>x.share===initial))
    const latest=await panel(successor)
    assert(latest.host)
    assert.equal(latest.members.length,3)
    assert.equal(latest.members.find(m=>m.userId===reader.userId).id,id(reader))
    assert.deepEqual((await panel(reader)).members,[])
    console.log('PASS concurrent ink, clear, host transfer, revoke, new source, stale stroke, public gap and private isolation')
    for(let round=1;round<=Number(process.env.FLOW_DUAL_ROUNDS||1);round++){
      await Promise.all([a,b].map(p=>p.evaluate(()=>{
        const s=window.__sfu
        window.oldPeer=s.localPeerId
        s.pc.close()
        s.ws.close()
      })))
      await Promise.all([a,b].map(async p=>{
        await p.waitForFunction(()=>window.__sfu.localPeerId!==window.oldPeer)
        await waitJoined(p)
      }))
      const state=await panel(successor)
      assert(state.host)
      assert.deepEqual(state.members.map(m=>m.id),latest.members.map(m=>m.id))
      for(const p of [a,b])assert(!await p.evaluate(()=>!!window.__sfu.audioSender?.track))
      console.log('PASS simultaneous reconnect, role and seat preserved',round)
    }
    await b.click('.leave-btn.danger')
    await b.click('.fb-btn.danger')
    await a.waitForFunction(()=>location.pathname==='/')
  }finally{await closeBrowser(browser)}
}
run().catch(e=>{console.error(e.name,e.message.slice(0,145),e.stack.split('\n').filter(x=>x.includes('room-recovery.cjs')));process.exitCode=1})
