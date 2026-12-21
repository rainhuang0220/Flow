// Force faults at the browser boundary only. This does not change any OS network settings.
const {lab}=require('./local.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const runs=Number(process.argv[2]||1)
const mic='button[aria-label="麦克风"]'
async function progress(page){
  await page.waitForFunction(async()=>{
    const pc=window.__sfu.pc
    if(!pc||pc.connectionState!=='connected')return false
    const audio=async()=>[...(await pc.getStats()).values()].filter(r=>r.type==='inbound-rtp'&&r.kind==='audio')
    const rows=await audio()
    await new Promise(r=>setTimeout(r,120))
    return (await audio()).some(r=>rows.some(x=>x.id===r.id&&r.packetsReceived>x.packetsReceived)) &&
      [...document.querySelectorAll('audio')].some(el=>!el.paused&&!el.muted&&el.currentTime>0)
  },{timeout:10000})
}
async function scenario(seat,kind,room){
  const events=[]
  const a=await seat(1,room,{mark:(generation,event)=>events.push({generation,event,at:performance.now()})})
  const b=await seat(2,room)
  const times=[]
  try{
    for(const s of [a,b]){
      await s.enter()
      await s.connected()
      await s.page.click(mic)
      await s.page.waitForSelector(mic+'[aria-pressed=true]')
    }
    await Promise.all([progress(a.page),progress(b.page)])
    for(let i=0;i<runs;i++){
      const ms=kind==='offline'?5000:0
      const fault=performance.now()
      await a.page.evaluate(kind=>{
        const client=window.__sfu
        window.before=client.localPeerId
        if(kind==='media'){
          // A synthetic failed ICE notification, then a real renegotiation and media transfer.
          Object.defineProperty(client.pc,'iceConnectionState',{value:'failed'})
          client.pc.oniceconnectionstatechange()
        }else{
          if(kind==='offline'){
            const renew=client.refreshTicket
            client.refreshTicket=async()=>{throw Error('offline')}
            window.restore=()=>{client.refreshTicket=renew;window.dispatchEvent(new Event('online'))}
            client.pc.close()
          }
          client.ws.close()
        }
      },kind)
      if(ms)await wait(ms)
      const start=performance.now()
      if(ms)await a.page.evaluate(()=>window.restore())
      await a.page.waitForFunction(()=>window.before!==window.__sfu.localPeerId)
      await a.connected()
      await Promise.all([progress(a.page),progress(b.page)])
      const elapsed=Math.round(performance.now()-start)
      assert.equal(a.joins(),i+2)
      assert.equal(await a.page.evaluate(()=>activeTracks()),1)
      times.push(elapsed)
      console.log(JSON.stringify({kind,i,elapsed,faultMs:Math.round(start-fault),events:events.splice(0).filter(e=>e.at>=fault).map(e=>({generation:e.generation,event:e.event,ms:Math.round(e.at-fault)}))}))
    }
  }finally{
    times.sort((x,y)=>x-y)
    console.log(JSON.stringify({kind,attempts:runs,duplexPackets:times.length,p95:times[Math.ceil(.95*times.length)-1]??null}))
    await Promise.all([a.context.close(),b.context.close()])
  }
}
lab(async({seat})=>{
  const outcomes=await Promise.allSettled(['signal','media','offline'].map((kind,i)=>scenario(seat,kind,String(835000000+i))))
  for(const r of outcomes)if(r.status==='rejected'){console.error(r.reason.name,r.reason.stack.split('\n').filter(x=>x.includes('recovery.cjs')));process.exitCode=1}
}).catch(e=>{console.error(e.name);process.exitCode=1})
