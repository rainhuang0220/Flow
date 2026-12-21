// Run from frontend. All seats use separate contexts against the same loopback SFU.
const assert=require('node:assert/strict')
const {waitForCapacity}=require('./capacity.cjs')
const {syncSources}=require('./publisher-map.cjs')
const {measureHome,timerProblem}=require('./home-timers.cjs')
const {serverEvents,observePath}=require('./path-events.cjs')
const {lab}=require('./local.cjs')
const args=process.argv.slice(2)
const has=key=>args.includes('--'+key)
const seats=Number(args.find(x=>x.startsWith('--seats='))?.slice(8)||2)
const hosted=seats===50 || has('hosted')
const smoke=has('smoke')
assert([2,8,20,50].includes(seats)||(smoke&&seats===3))
const interval=smoke?5000:60000
const count=smoke?4:has('180')?180:90
const warmup=smoke?1:15
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const metric=record=>console.log(JSON.stringify({v:2,...record}))
const extras=['captions','board','notebook'].filter(has)
const options={seats,ticks:count,hosted,share:has('share'),background:has('background'),extras,strict:true}
let stage='lab', currentSeat=0, attemptedTick
const detached=e=>/detached frame|frame was detached/i.test(e.message)

function instrument(captions){
  const active=new Map()
  // Count successful speech requests only. Never retain PCM or recognition output.
  if(captions){
    const speech=window.testSpeech={sent:0,done:0,errors:0}
    window.Worker=class extends Worker{
      constructor(...args){
        super(...args)
        const pending=new Set()
        const post=this.postMessage.bind(this)
        this.postMessage=(message,...transfer)=>{
          if(message?.type==='speech'){
            pending.add(message.id)
            speech.sent++
          }
          return post(message,...transfer)
        }
        this.addEventListener('message',({data})=>{
          if(!pending.delete(data?.id))return
          if(data.error)speech.errors++
          else speech.done++
        })
      }
    }
  }
  // Keep connection transitions even if a peer recovers between minute samples.
  const trace=window.testContinuity={last:[],offline:0,interruptions:0}
  const record=state=>{
    trace.last.push([Math.round(performance.now()),state])
    if(trace.last.length>8)trace.last.shift()
  }
  for(const name of ['offline','online'])window.addEventListener(name,()=>{
    if(name==='offline')trace.offline++
    record(name)
  })
  const peers=new Set()
  window.openPeers=()=>peers.size
  window.RTCPeerConnection=class extends RTCPeerConnection{
    constructor(...args){
      super(...args)
      peers.add(this)
      this.addEventListener('connectionstatechange',()=>{
        record(this.connectionState)
        if(['disconnected','failed'].includes(this.connectionState))trace.interruptions++
      })
    }
    close(){
      super.close()
      peers.delete(this)
    }
  }
  const timeout=window.setTimeout, interval=window.setInterval
  window.setTimeout=(f,d,...args)=>{
    const id=timeout(()=>{active.delete(id);f(...args)},d)
    active.set(id,false)
    return id
  }
  window.setInterval=(...a)=>{const id=interval(...a);active.set(id,true);return id}
  for(const name of ['clearInterval','clearTimeout']){
    const clear=window[name]
    window[name]=id=>{active.delete(id);clear(id)}
  }
  window.timerCount=()=>active.size
  window.homeTimers=()=>({visible:!document.hidden,online:navigator.onLine,
    timers:active.size,intervals:[...active.values()].filter(Boolean).length})
}

async function sample(s,gc=false){
  const {page,cdp}=s
  if(gc)await cdp.send('HeapProfiler.collectGarbage',{},{timeout:55000})
  const {metrics}=await cdp.send('Performance.getMetrics')
  const cpu=metrics.find(x=>x.name==='TaskDuration').value
  const heap=metrics.find(x=>x.name==='JSHeapUsedSize').value
  const now=performance.now()
  const taskRatio=(cpu-s.last.cpu)*1000/(now-s.last.now)
  s.last={cpu,now}
  const state=await page.evaluate(async sources=>{
    const pc=window.__sfu?.pc
    const connected=pc?.connectionState==='connected'
    const stats=connected?[...(await pc.getStats()).values()]:[]
    const inbound=stats.filter(r=>r.type==='inbound-rtp')
    const sum=(kind,k)=>inbound.filter(r=>r.kind===kind).reduce((n,r)=>n+(r[k]||0),0)
    const audioBySeat={}
    for(const {id,peer} of sources){
      if(!peer){audioBySeat[id]=0;continue}
      const tracks=window.__sfu?.remoteStreams.get(peer)?.getAudioTracks().filter(t=>t.readyState==='live')||[]
      const rows=inbound.filter(r=>r.kind==='audio'&&r.trackIdentifier===tracks[0]?.id)
      audioBySeat[id]=tracks.length===1&&rows.length===1?rows[0].packetsReceived:0
    }
    return {connected:Number(connected),meeting:Number(!!document.querySelector('.leave-btn')),
      timers:timerCount(),tracks:activeTracks(),receivers:pc?.getReceivers().filter(r=>r.track.readyState==='live').length||0,
      audioBySeat:connected?audioBySeat:null,audio:connected?sum('audio','packetsReceived'):null,
      video:connected?sum('video','framesDecoded'):null,freezeSeconds:connected?sum('video','totalFreezesDuration'):null,
      captions:Number(!!document.querySelector('.caption-dock[aria-pressed=true]')),
      speech:window.testSpeech,
      board:Number(!!document.querySelector('[data-testid=board-btn][aria-pressed=true]')&&
        !!document.querySelector('.whiteboard .paper polyline:not(.preview)')),
      notebook:Number(!!document.querySelector('.note-dock.on')&&document.querySelector('.book > textarea')?.value.includes('local soak')),
      continuity:window.testContinuity,hidden:Number(document.hidden)}
  },s.sources)
  return {...state,joins:s.joins(),publisherChanged:!!s.publisherChanged,heap,gc,taskRatio,workers:page.workers().length}
}

async function headroom(){
  if(smoke)return
  stage='waiting for host capacity'
  await waitForCapacity(seats)
  stage='lab'
}

const epoch=Date.now()
const server=serverEvents(epoch)
headroom().then(()=>lab(async({seat,browser,hostedGrant})=>{
  let failed=false
  const {sampleProblems,collectAt}=await import('./summarize.mjs')
  const retries=[]
  const system=await browser.target().createCDPSession()
  async function cpuSnapshot(){
    const {processInfo}=await system.send('SystemInfo.getProcessInfo')
    return {at:performance.now(),cpu:new Map(processInfo.map(p=>[p.id,p.cpuTime]))}
  }
  const room='841000001', sessions=[]
  stage='grant'
  if(hosted) await hostedGrant(room)
  async function prepare(id){
    for(let attempt=0;;attempt++){
      let s
      try{
        stage='new context'
        s=await seat(id,room,{hosted,liveRoster:true})
        const {page}=s
        page.setDefaultNavigationTimeout(60000)
        page.setDefaultTimeout(45000)
        stage='instrument'
        await page.evaluateOnNewDocument(observePath,epoch)
        await page.evaluateOnNewDocument(instrument,has('captions')&&id===1)
        s.cdp=await page.createCDPSession()
        await s.cdp.send('Performance.enable')
        stage='home'
        await s.home()
        await page.bringToFront()
        await page.waitForSelector('.join-check')
        s.before=await measureHome(()=>page.evaluate(()=>homeTimers()),wait)
        return s
      }catch(error){
        // A lost frame on the initial home page can be retried once. No
        // retry after admission or once meeting navigation has begun.
        if(attempt||!detached(error)||s?.joins())throw error
        retries.push({seat:id,stage,reason:'detached frame'})
        await s?.context.close()
      }
    }
  }
  for(let id=1;id<=seats;id++){
    currentSeat=id
    const s=await prepare(id)
    const {page}=s
    page.on('error',()=>{failed=true;metric({stage,seat:id,error:'page crashed'})})
    page.on('pageerror',e=>{failed=true;metric({stage,seat:id,error:e.name})})
    stage='admission'
    await s.enter()
    stage='media'
    await s.connected()
    s.last={cpu:0,now:performance.now()}
    s.id=id
    sessions.push(s)
    if(id<= (hosted?1:2)){
      stage='mic'
      await page.click('button[aria-label="麦克风"]')
      await page.waitForSelector('button[aria-label="麦克风"][aria-pressed=true]')
    }
  }
  currentSeat=1
  stage='sources'
  assert(await syncSources(sessions,hosted),'missing or ambiguous publisher')
  const main=sessions[0].page
  await main.bringToFront()
  if (!hosted) await main.waitForFunction(async()=>{
    const pc=window.__sfu.pc
    return pc.signalingState==='stable' && [...(await pc.getStats()).values()].some(r=>r.type==='inbound-rtp'&&r.kind==='audio'&&r.packetsReceived>3)
  })
  await main.waitForFunction(()=>window.__sfu.pc.signalingState==='stable')
  if(has('share')){
    stage='share'
    await main.click('[data-testid=share-btn]')
    await main.waitForSelector('.tile.screen video').catch(async e=>{console.error(await main.evaluate(()=>[window.__sfu.pc.signalingState, activeTracks(),!!document.querySelector('.tile.screen') ]));throw e})
  }
  if(has('captions')){
    stage='captions'
    await main.$eval('.caption-dock',el=>el.click())
    await main.waitForSelector('.personal > button:not(.primary)',{visible:true})
    await main.$eval('.personal > button:not(.primary)',el=>el.click())
    await main.waitForSelector('.caption-dock[aria-pressed=true]',{timeout:120000})
    stage='first speech result'
    await main.waitForFunction(()=>window.testSpeech.done>0,{timeout:90000})
  }
  if(has('board')){
    stage='board'
    await main.$eval('[data-testid=board-btn]',el=>el.click())
    await main.waitForSelector('[data-testid=board-btn][aria-pressed=true]')
    await main.waitForFunction(()=>document.querySelector('.whiteboard .hint')?.innerText.includes('参会者'))
    const box=await (await main.$('.whiteboard .paper')).boundingBox()
    const x=box.x+box.width/2,y=box.y+box.height/2
    await main.mouse.move(x-50,y-20)
    await main.mouse.down()
    await main.mouse.move(x+50,y+20,{steps:6})
    await main.mouse.up()
    await main.waitForSelector('.whiteboard .paper polyline:not(.preview)')
  }
  if(has('notebook')){
    stage='notebook'
    await main.$eval('.note-dock',el=>el.click())
    await main.waitForSelector('.note-dock.on')
    await main.type('.book > textarea','local soak')
  }
  if(has('background')){
    stage='background'
    // Tabs in separate Chrome windows can stay visible independently.
    // Avoid an extra renderer for any seat that is already in the background.
    for(const s of sessions){
      currentSeat=s.id
      if(!await s.page.evaluate(()=>document.hidden))await (await s.context.newPage()).bringToFront()
    }
  }
  stage='baseline'
  for(const s of sessions){
    currentSeat=s.id
    s.prev=await sample(s)
    if(has('background'))assert.equal(s.prev.hidden,1,'foreground baseline')
  }
  let previous=await cpuSnapshot()
  const started=performance.now(), wall=Date.now()
  for(let tick=1;tick<=count;tick++){
    stage='sample'
    currentSeat=0
    attemptedTick=tick
    await wait(Math.max(0,started+tick*interval-performance.now()))
    if(!smoke && Date.now()-wall>=(tick+1)*interval)throw Error('missed a full sampling interval')
    const current=await cpuSnapshot()
    // Process CPU seconds over wall seconds, including browser and renderers.
    let cpuSeconds=0
    for(const [pid,value] of current.cpu)cpuSeconds+=Math.max(0,value-(previous.cpu.get(pid)??0))
    const browserCpuPercent=100000*cpuSeconds/(current.at-previous.at)
    previous=current
    await syncSources(sessions,hosted)
    for(const s of sessions){
      currentSeat=s.id
      const gc=collectAt(tick,count)
      const row=await sample(s,gc)
      // A laptop can sleep during collection, including on the final tick.
      if(!smoke && Date.now()-wall>=(tick+1)*interval)throw Error('missed a full sampling interval')
      if(tick===warmup)s.base=row
      const growth=gc&&s.base?row.heap/s.base.heap-1:null
      const expectAudio=!hosted||s.id!==1
      const expectVideo=has('share')&&s.id!==1
      const lost=(expectAudio&&row.audio<=(s.prev?.audio||0))||(expectVideo&&row.video<=(s.prev?.video||0))
      const sampleRow={v:2,seat:s.id,tick,elapsedMs:Math.round(performance.now()-started),browserCpuPercent,...row,growth,lost:row.connected?Number(lost):null}
      // The share is live while the workload starts. Keep the counters from
      // before the timed run as well as Chrome's unadjusted cumulative values.
      if(tick===1){
        sampleRow.initialVideo=s.prev.video
        sampleRow.initialFreezeSeconds=s.prev.freezeSeconds
      }
      if(sampleProblems(sampleRow,s.prev,options).length||
        (!smoke&&growth>.15&&((tick-warmup)%60===0||tick===count))){
        failed=true
        s.firstProblem??=tick
      }
      if(s.firstProblem===tick||s.firstProblem===tick-1){
        sampleRow.incident={at:Date.now()-epoch,server:server.forSeat(s.id),
          browser:await s.page.evaluate(()=>window.testPath)}
      }
      metric(sampleRow)
      s.prev=row
    }
  }
  stage='leave'
  attemptedTick=undefined
  for(const s of sessions){
    const {page,id}=s
    currentSeat=id
    await page.bringToFront()
    await page.evaluate(()=>document.querySelector('.leave-btn').click())
    await page.waitForSelector('.fb-actions .primary')
    await page.click('.fb-actions .primary')
    await page.waitForFunction(()=>!location.pathname.startsWith('/meeting/'))
    await page.waitForSelector('.join-check')
    await wait(1500)
    const {visible,online,...after}=await page.evaluate(()=>({live:activeTracks(),...homeTimers(),openPeers:openPeers()}))
    if(!visible||!online)throw Error('home unavailable after leave')
    const exit={seat:id,exit:1,baseline:s.before.timers,baselineIntervals:s.before.intervals,...after,workers:page.workers().length}
    if(exit.live>0||exit.openPeers||exit.workers||timerProblem(exit))failed=true
    metric(exit)
  }
  metric({seats,hosted,smoke,extras,retries,gcPolicy:'checkpoints',failed})
  if(failed)process.exitCode=1
},{onServerLine:server.line})).catch(e=>{
  const error=e.publisherSeat ? e.cause : e
  const lostFrame=detached(error)
  metric({stage:e.publisherSeat?'publisher lookup':stage,seat:e.publisherSeat||currentSeat||undefined,
    attemptedTick,pageClosed:e.pageClosed,error:lostFrame?'detached frame':error.name,
    message:lostFrame?undefined:error.message.slice(0,120)})
  process.exitCode=1
})
