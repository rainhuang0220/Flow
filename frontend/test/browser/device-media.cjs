// One real SFU sender with two paired browsers and one independent listener.
// Synthetic capture, real loopback meeting, device pairing and media paths.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {account,api,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
const closeBrowser=require('./close-browser.cjs')
const {watchDevicePeers}=require('./device-continuity.cjs')
assert(process.env.FLOW_INTEGRATION_URL)
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function press(page,label){
  await page.bringToFront()
  const button=await page.waitForFunction(name=>[...document.querySelectorAll('button')].find(
    b=>b.offsetWidth && !b.disabled && b.textContent.trim()===name),{},label)
  await button.click()
  await button.dispose()
}
const stats=async()=>{
  const rows=[...(await (window.__sfu?.pc || window.pcs[0]).getStats()).values()].filter(s=>s.type==='inbound-rtp')
  const total=(kind,key)=>rows.filter(r=>r.kind===kind).reduce((sum,r)=>sum+(r[key]||0),0)
  return {frames:total('video','framesDecoded'),audio:total('audio','packetsReceived'),
    energy:total('audio','totalAudioEnergy')}
}
async function observe(page){
  await page.evaluateOnNewDocument(()=>{
    window.pcs=[]
    window.RTCPeerConnection=class extends RTCPeerConnection{
      constructor(...args){super(...args); window.pcs.push(this)}
    }
  })
}
async function trace(page){
  return page.evaluate(async()=>Promise.all(window.pcs.map(async pc=>({
    state:pc.connectionState, signal:pc.signalingState,
    audio:pc.getTransceivers().filter(t=>t.receiver.track.kind==='audio').map(t=>[
      t.currentDirection,t.receiver.track.muted,t.sender.track?.readyState,t.sender.track?.enabled,t.sender.track?.muted]),
    counts:[...(await pc.getStats()).values()].filter(s=>s.kind==='audio'&&['inbound-rtp','outbound-rtp','media-source'].includes(s.type))
      .map(s=>[s.type,s.packetsReceived??s.packetsSent,s.totalAudioEnergy])
  }))))
}
async function run(){
  const browser=await puppeteer.launch({timeout:90000,
    executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--mute-audio','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']})
  try{
    const [host,reader]=await Promise.all(['Presenter','Audience'].map(account))
    const {roomId}=await api('/meeting/create',{token:host.token,data:{roomName:'Device media'}})
    const path='/meeting/'+roomId
    const roster=async()=> (await api(path+'/governance',{token:host.token})).members.map(x=>x.id).sort()
    const {page:primary}=await browserPage(browser,host)
    const {page:other}=await browserPage(browser,reader)
    await observe(primary)
    await observe(other)
    await primary.evaluateOnNewDocument(()=>{
      navigator.mediaDevices.getDisplayMedia=async()=>{
        const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')
        canvas.width=960
        canvas.height=540
        const stream=canvas.captureStream(5)
        const interval=setInterval(()=>{
          if(!stream.active)return clearInterval(interval)
          ctx.fillStyle='#183855'
          ctx.fillRect(0,0,960,540)
          ctx.fillStyle='white'
          ctx.fillText(String(performance.now()),100,100)
        },200)
        return stream
      }
    })
    for(const page of [primary,other]){
      await page.goto(new URL(path,base).href)
      await waitJoined(page)
    }
    const seats=await roster()
    assert.equal(seats.length,2)
    await primary.bringToFront()
    await primary.click('[data-testid=share-btn]')
    await other.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth,{polling:200})
    await primary.click('[data-testid=settings-btn]')
    await wait(300)
    await press(primary,'通用')
    async function pair(width,height){
      await press(primary,'连接其他设备')
      await primary.waitForFunction(()=>/^\d{8}$/.test(document.querySelector('.devices strong')?.textContent))
      const code=await primary.$eval('.devices strong',el=>el.textContent)
      const {page:p}=await browserPage(browser,host)
      await observe(p)
      await p.setViewport({width,height})
      await p.evaluateOnNewDocument(()=>{
        const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        navigator.mediaDevices.getUserMedia=async opts=>{
          const stream=await gum(opts)
          window.captured=stream.getAudioTracks()[0]
          return stream
        }
      })
      await p.goto(new URL('/meeting/companion',base).href)
      await p.waitForSelector('input')
      await p.type('input',code)
      await press(p,'连接')
      await p.waitForFunction(()=>document.querySelector('video')?.videoWidth)
      return p
    }
    const phone=await pair(390,844)
    const tablet=await pair(1024,768)
    for(const p of [phone,tablet])assert(await p.evaluate(()=>!window.captured && document.querySelector('audio').paused))
    await press(phone,'本机接听')
    await press(phone,'开麦')
    await primary.waitForFunction(()=>window.__sfu.audioSender?.track?.readyState==='live',{polling:200})
    await press(tablet,'批注')
    const inkPixels=()=>{
      const c=document.querySelector('.tile.screen .anno-cv')
      if(!c?.width || !c.height)return 0
      const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data
      let n=0
      for(let i=3;i<data.length;i+=4)if(data[i])n++
      return n
    }
    async function stroke(row){
      await tablet.bringToFront()
      const box=await (await tablet.waitForSelector('.anno-cv',{visible:true})).boundingBox()
      const pages=[primary,other]
      const before=await Promise.all(pages.map(p=>p.evaluate(inkPixels)))
      const y=box.y+box.height*(.38+row*.04)
      await tablet.mouse.move(box.x+box.width*.35,y)
      await tablet.mouse.down()
      await tablet.mouse.move(box.x+box.width*.65,y,{steps:12})
      await tablet.mouse.up()
      for(const [j,p] of pages.entries()){
        for(let k=0;k<40 && await p.evaluate(inkPixels)<=before[j];k++)await wait(250)
        assert(await p.evaluate(inkPixels)>before[j],'new stroke missing on '+(j?'listener':'primary'))
      }
    }
    await stroke(0)
    console.log('PASS paired browsers, tablet stroke visible to primary and remote listener')
    // The receiver must hear the companion even when every other mic is off.
    const quiet=await other.evaluate(stats)
    await wait(3000)
    const first=await other.evaluate(stats)
    if(first.energy-quiet.energy<=0.001)console.log(JSON.stringify({primary:await trace(primary),phone:await trace(phone),quiet,first}))
    assert(first.audio>quiet.audio && first.energy-quiet.energy>0.001,'one-way companion audio missing')
    console.log('PASS companion audible before independent listener unmutes')
    await other.bringToFront()
    await other.click('[aria-label="麦克风"]')
    await other.waitForSelector('[aria-label="麦克风"][aria-pressed=true]')
    await wait(1800)
    const pages=Object.entries({primary,other,phone,tablet})
    await Promise.all(pages.map(([,page])=>page.evaluate(watchDevicePeers)))
    async function checkPeers(tick){
      const issues=await Promise.all(pages.map(async([role,page])=>{
        const reason=await page.evaluate(()=>window.devicePeerProblem?window.devicePeerProblem():'document replaced')
        return reason&&role+' '+reason
      }))
      if(issues.some(Boolean)){
        // The final error is length-limited. Save all four roles here before
        // teardown, without any credentials, device labels or ICE addresses.
        const companions=await Promise.all([phone,tablet].map(page=>page.evaluate(()=>({
          micLive:window.captured?.readyState==='live',
          playing:document.querySelector('audio')?.paused===false,
          videoAttached:!!document.querySelector('video')?.srcObject
        })).catch(()=>null)))
        console.log(JSON.stringify({interruptionAt:tick,issues:issues.filter(Boolean),phone:companions[0],tablet:companions[1]}))
        throw Error('media interruption tick='+tick+' '+issues.filter(Boolean).join(', '))
      }
    }
    await checkPeers(0)
    let down=await phone.evaluate(stats)
    const long=process.argv.includes('--30min')
    const start=Date.now()
    let prev=await other.evaluate(stats)
    let previous=[0,0]
    for(let i=1;i<=(long?30:3);i++){
      await wait(Math.max(0,start+i*(long?60000:3000)-Date.now()))
      if(Date.now()-start>=(i+1)*(long?60000:3000))throw Error('missed media sample')
      await checkPeers(i)
      if(long?i%5===0:i===2)await stroke(long?i/5:1)
      const current=await other.evaluate(stats)
      const received=await phone.evaluate(stats)
      // Chrome comfort noise alone produces a tiny positive energy delta.
      const audible=current.energy-prev.energy>0.001 && received.energy-down.energy>0.001
      if(!audible || current.audio<=prev.audio || received.audio<=down.audio){
        console.log(JSON.stringify({primary:await trace(primary),phone:await trace(phone),prev,current,down,received}))
      }
      for(const key of ['frames','audio','energy'])assert(current[key]>prev[key],key+' stalled')
      assert(received.audio>down.audio,'companion receive stalled')
      assert(audible,'synthetic audio missing')
      down=received
      const pairFrames=await Promise.all([phone,tablet].map(p=>p.evaluate(()=>document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames)))
      assert(pairFrames.every((n,j)=>n>previous[j]))
      assert(await phone.evaluate(()=>window.captured?.readyState==='live'&&!document.querySelector('audio').paused))
      assert(await tablet.evaluate(()=>!window.captured && document.querySelector('audio').paused))
      assert.deepEqual(await roster(),seats)
      await checkPeers(i)
      const elapsedMs=Date.now()-start
      console.log(JSON.stringify({tick:i,elapsedMs,...current,down,pairFrames,seats:seats.length}))
      // A slow stroke or stats collection can cross a minute after the
      // pre-sample check, even on the very last tick.
      if(long)assert(elapsedMs<(i+1)*60000,'media sample completed outside its minute')
      prev=current
      previous=pairFrames
    }
    await press(primary,'收回音频')
    await phone.waitForFunction(()=>window.captured?.readyState==='ended'&&document.querySelector('audio').paused,{polling:250})
    await primary.waitForFunction(()=>!window.__sfu.audioSender?.track)
    await wait(1200)
    const stopped=await other.evaluate(stats)
    await wait(1600)
    const final=await other.evaluate(stats)
    assert.equal(final.audio,stopped.audio)
    assert(final.frames>stopped.frames)
    await primary.click('[data-testid=drawer-close]')
    await primary.click('.leave-btn.danger')
    await primary.click('.fb-btn.danger')
    await other.waitForFunction(()=>location.pathname==='/',{polling:200})
    const attendance=await api('/meeting/participants/'+roomId,{token:host.token})
    assert.deepEqual(attendance.map(x=>x.id).sort(),seats)
    assert.deepEqual(attendance.map(x=>x.userId).sort(),[host.userId,reader.userId].sort())
    assert(attendance.every(x=>x.leaveTime))
    console.log('PASS attendance exactly once per account, all seats closed')
    console.log('PASS real SFU, one host seat, microphone release stops audio and preserves screen')
  }finally{await closeBrowser(browser)}
}
run().catch(e=>{console.error(e.name,e.message.slice(0,100),e.stack.split('\n').filter(s=>s.includes('device-media.cjs')));process.exitCode=1})
