// Inject transport samples, verify what Chrome actually applied to the sender.
const assert=require('node:assert/strict')
const {lab}=require('./local.cjs')
lab(async({seat})=>{
  const a=await seat(1,'844000000')
  await a.enter()
  await a.connected()
  await a.page.click('[data-testid=share-btn]')
  await a.page.waitForFunction(()=>window.__sfu.videoSender?.track&&window.__sfu.pc.signalingState==='stable')
  const caps=await a.page.evaluate(async()=>{
    const client=window.__sfu
    const sender=client.videoSender
    const original=sender.track
    client.disarmMediaWatch()
    const caps=[]
    for(let i=0;i<10;i++){
      const bad=i<4
      client.adaptShare(2000*(i+1),[{type:'candidate-pair',state:'succeeded',nominated:true,currentRoundTripTime:.15,availableOutgoingBitrate:bad?512000:5000000},
        {type:'remote-inbound-rtp',kind:'audio',fractionLost:bad?.03:0}])
      await client._adapting
      const e=sender.getParameters().encodings[0]
      caps.push({rate:e.maxBitrate,fps:e.maxFramerate,same:sender.track===original})
    }
    return caps
  })
  assert(caps.every(r=>r.same))
  assert.deepEqual(caps.map(r=>r.rate).slice(1),[320000,320000,220000,220000,220000,320000,320000,320000,3500000])
  assert.deepEqual(caps.map(r=>r.fps).slice(1),[8,8,6,6,6,8,8,8,30])
  console.log('PASS Chrome sender caps and two-step recovery')
}).catch(e=>{console.error(e);process.exitCode=1})
