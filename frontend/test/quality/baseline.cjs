const {lab}=require('./local.cjs')
const runs=Number(process.argv[2]||1)
const mic='button[aria-label="麦克风"]'
lab(async ({seat})=>{
  const {createTimeline}=await import('./timeline.mjs')
  const {summarizeAttempts}=await import('./attempts.mjs')
  const grouped={cold:[],warm:[]}
  for(let i=0;i<runs;i++){
    let t
    const pair=await Promise.all(['a','b'].map((side,n)=>seat(n+1,String(810000000+i),{mark:(gen,event)=>t.mark(side,gen,event)})))
    for (const phase of ['cold','warm']) {
      t=createTimeline()
      let stage='enter'
      try{
        await Promise.all(pair.map(a=>a.enter()))
        stage='connect'
        await Promise.all(pair.map(a=>a.connected()))
        stage='open'
        for(const a of pair){
          await a.page.click(mic)
          await a.page.waitForSelector(mic+'[aria-pressed=true]')
        }
        stage='stream'
        await Promise.all(pair.map(a=>a.page.waitForFunction(async()=>{
          const stats=await window.__sfu.pc.getStats()
          return [...stats.values()].some(r=>r.type==='inbound-rtp' && r.kind==='audio' && r.packetsReceived>0)
        })))
        stage='play'
        await Promise.all(pair.map(a=>a.page.waitForFunction(()=>[...document.querySelectorAll('audio')].some(el=>!el.paused && !el.muted && el.currentTime>0))))
        stage='frame'
        await pair[0].page.click('[data-testid=share-btn]')
        await pair[1].page.bringToFront()
        await pair[1].page.waitForFunction(()=>[...document.querySelectorAll('video')].some(el=>el.videoWidth && el.currentTime>0))
        t.mark('b',pair[1].joins(),'firstFrame')
        stage='ok'
      }catch(e){
        process.exitCode=1
        if(process.env.FLOW_DEBUG) console.error(e.name,stage)
      }
      const result=t.snapshot()
      grouped[phase].push(result.attempt)
      console.log(JSON.stringify({phase,i,stage,...result}))
      await Promise.all(pair.map(a=>a.page.goto('about:blank')))
    }
    await Promise.all(pair.map(a=>a.context.close()))
  }
  for(const phase of ['cold','warm']) console.log(JSON.stringify({phase,...summarizeAttempts(grouped[phase])}))
}).catch(e=>{console.error(e.name);process.exitCode=1})
