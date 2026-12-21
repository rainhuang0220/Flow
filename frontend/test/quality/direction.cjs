// Three real browser seats. The temporary Go build drops only A -> C audio.
// Both control directions and the stalled direction use unmodified getStats.
const assert=require('node:assert/strict')
const {lab}=require('./local.cjs')
const mic='button[aria-label="麦克风"]'
lab(async({seat,pauseAudio})=>{
  const room='839000001'
  const sessions=[]
  for(const id of [1,2,3]){
    const s=await seat(id,room)
    await s.enter()
    await s.connected()
    sessions.push(s)
    if(id<3){
      await s.page.click(mic)
      await s.page.waitForSelector(mic+'[aria-pressed=true]')
    }
  }
  const [a,b,c]=sessions
  const [first,second]=await Promise.all([a,b].map(s=>s.page.evaluate(()=>window.__sfu.localPeerId)))
  async function packets(session,ids){
    return session.page.evaluate(async ids=>{
      const s=window.__sfu
      const rows=[...(await s.pc.getStats()).values()]
      return ids.map(id=>{
        const track=s.remoteStreams.get(id)?.getAudioTracks()[0]?.id
        return rows.find(r=>track && r.type==='inbound-rtp' && r.trackIdentifier===track)?.packetsReceived || 0
      })
    },ids)
  }
  async function counts(){
    return (await Promise.all([packets(c,[first,second]),packets(b,[first])])).flat()
  }
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const alertVisible=()=>document.body.innerText.includes('音频未送达')
  for(let i=0;i<50 && (await counts()).some(x=>x<5);i++)await wait(100)
  assert((await counts()).every(x=>x>=5),'missing inbound audio before trial')
  await c.page.evaluate(id=>{
    const receive=window.__sfu.onProgress
    window.__sfu.onProgress=result=>{
      window.expectedOnly=result.stalled.length===1 && result.stalled[0]===id
      receive(result)
    }
  },first)
  // Establish two normal sampling periods before the first interruption.
  await wait(2300)
  for(let i=0;i<3;i++){
    assert.equal(await c.page.evaluate(alertVisible),false)
    const start=performance.now()
    pauseAudio(true)
    await wait(300)
    const before=await counts()
    await c.page.waitForFunction(alertVisible,{timeout:9700})
    const detected=Math.round(performance.now()-start)
    const after=await counts()
    const delta=after.map((v,j)=>v-before[j])
    assert.equal(delta[0],0)
    assert(delta[1]>0 && delta[2]>0)
    assert(detected<=10000)
    const label=await c.page.evaluate(()=>document.body.innerText.split('\n').find(x=>x.includes('音频未送达')))
    assert.equal(await c.page.evaluate(()=>window.expectedOnly),true)
    assert(label.toLowerCase().includes('local1')&&!label.toLowerCase().includes('local2'),label)
    const resumed=performance.now()
    pauseAudio(false)
    await c.page.waitForFunction(()=>!document.body.innerText.includes('音频未送达'),{timeout:4000})
    const cleared=Math.round(performance.now()-resumed)
    assert(cleared<=4000 && (await counts())[0]>after[0])
    console.log(JSON.stringify({trial:i+1,detected,cleared,delta}))
    await wait(1250+i*240)
  }
},{directionFault:true}).catch(e=>{console.error(e);process.exitCode=1})
