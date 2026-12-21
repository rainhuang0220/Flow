// Real loopback datagrams over a disposable SFU socket. No system network changes.
const {lab}=require('./local.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const trials=Number(process.argv[2]||1)
assert(Number.isInteger(trials)&&trials>=1&&trials<=100)

async function trial(a,b,setWeak,attempt){
  for(const x of [a,b]){
    await x.enter()
    await x.connected()
    await x.page.click('button[aria-label="麦克风"]')
    await x.page.waitForSelector('button[aria-label="麦克风"][aria-pressed=true]')
  }
  for(const x of [a,b])await x.page.waitForFunction(async()=>{
    const pc=window.__sfu.pc
    return pc.signalingState==='stable' && [...(await pc.getStats()).values()].some(r=>
      r.type==='inbound-rtp' && r.kind==='audio' && r.packetsReceived>10)
  })
  await a.page.evaluate(()=>{
    const voice=window.__sfu.voice
    const sample=voice.sample.bind(voice)
    voice.sample=(...args)=>{
      const result=sample(...args)
      window.observed=result.metrics
      return result
    }
    const original=navigator.mediaDevices.getDisplayMedia
    navigator.mediaDevices.getDisplayMedia=async ()=>{
      const stream=await original()
      const canvas=stream.getVideoTracks()[0].canvas
      if(canvas){
        const g=canvas.getContext('2d')
        const image=g.createImageData(160,90)
        let seed=42
        const id=setInterval(()=>{
          if(!stream.active){clearInterval(id);return}
          for(let i=0;i<image.data.length;i+=4){
            seed=(Math.imul(seed,1664525)+1013904223)>>>0
            image.data[i]=image.data[i+1]=image.data[i+2]=seed>>>24
            image.data[i+3]=255
          }
          g.putImageData(image,0,0)
        },100)
      }
      return stream
    }
  })
  await a.page.click('[data-testid=share-btn]')
  await b.page.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth>0,{timeout:20000})
  async function sample(page){
    return page.evaluate(async()=>{
      const s=window.__sfu
      if(!s.pc || s.pc.connectionState!=='connected')throw Error('lost peer connection during link trial')
      const stats=[...(await s.pc.getStats()).values()]
      const pair=stats.find(x=>x.type==='candidate-pair' && x.nominated && x.state==='succeeded')
      const received=k=>stats.find(x=>x.type==='inbound-rtp' && x.kind===k)
      return {metrics:window.observed,audio:received('audio')?.packetsReceived||0,video:received('video')?.framesDecoded||0,
        cap:s.videoSender?.getParameters().encodings[0]?.maxBitrate,
        rtt:Math.round(1000*pair?.currentRoundTripTime),available:Math.round(pair?.availableOutgoingBitrate)}
    })
  }
  const phases=[]
  for(const [phase,seconds] of [['base',8],['weak',26],['restored',24]]){
    if(phase!=='base')setWeak(phase==='weak')
    const start=performance.now()
    const rows=[]
    for(let i=1;i<=seconds;i++){
      await wait(Math.max(0,start+1000*i-performance.now()))
      const [x,y]=await Promise.all([sample(a.page),sample(b.page)])
      const row={phase,attempt,ms:Math.round(performance.now()-start),...x,video:y.video,other:y.audio}
      rows.push(row)
      console.log(JSON.stringify(row))
    }
    phases.push(rows)
  }
  const [base,weak,restored]=phases
  assert(weak.some(r=>r.rtt>=130))
  assert(weak.some(r=>r.cap<=320000))
  for(const k of ['audio','other','video'])assert(weak.at(-1)[k]>weak[0][k],k)
  const first=restored.find(r=>r.cap>weak.at(-1).cap)
  assert(first && first.ms<=15000,'no upshift within 15s')
  assert.equal(base[0].cap,3500000)
  assert.equal(restored.at(-1).cap,3500000)
  assert(restored.slice(restored.indexOf(first)).every((r,i,rows)=>i===0||r.cap>=rows[i-1].cap),'repeated downshift')
  return first.ms
}

lab(async({seat,setWeak})=>{
  const results=[]
  for(let attempt=1;attempt<=trials;attempt++){
    const room=String(834000000+attempt)
    const sessions=[]
    try{
      for(const id of [1,2]){
        const s=await seat(id,room)
        sessions.push(s)
        s.page.setDefaultNavigationTimeout(60000)
      }
      const ms=await trial(...sessions,setWeak,attempt)
      results.push(ms)
      console.log(JSON.stringify({attempt,ok:true,upshiftMs:ms}))
    }catch(e){
      process.exitCode=1
      console.log(JSON.stringify({attempt,ok:false,error:e.name,reason:e.message.split('\n')[0].slice(0,95)}))
    }finally{
      setWeak(false)
      await Promise.all(sessions.map(s=>s.context.close()))
    }
  }
  const times=results.sort((a,b)=>a-b)
  const p95=times.length>=20?times[Math.ceil(times.length*.95)-1]:null
  console.log(JSON.stringify({trials,passed:times.length,p95}))
},{shaped:true}).catch(e=>{console.error(e);process.exitCode=1})
