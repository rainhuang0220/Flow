import test from 'node:test'
import assert from 'node:assert/strict'
import {createVoicePriority} from '../../src/utils/voice-priority.js'
import {watchOutput} from '../../src/utils/output-watch.js'

import {createFeedbackRisk} from '../../src/utils/feedback-risk.js'

const base=Object.freeze({width:2560,height:1600,frameRate:30,maxFrameRate:30,maxBitrate:8000000})
const pair=(kbps,ms=150)=>({id:'pair',type:'candidate-pair',state:'succeeded',nominated:true,currentRoundTripTime:ms/1000,availableOutgoingBitrate:1000*kbps})
test('A04: bandwidth decline caps frames before pixels, recovers the preferred profile in 12 seconds',()=>{
  const machine=createVoicePriority()
  let t=0
  const step=(...rows)=>machine.sample(t+=2000,rows,base)
  assert.equal(step(pair(5000)).changed,false)
  step(pair(512))
  const one=step(pair(512))
  assert.equal(one.level,1)
  assert.equal(one.profile.width,base.width)
  assert.equal(one.profile.maxBitrate,320000)
  step(pair(512))
  const two=step(pair(512))
  assert.deepEqual([two.level,two.profile.width,two.profile.height,two.profile.maxFrameRate],[2,864,540,6])
  for(let i=0;i<8;i++)assert.equal(step(pair(i%2?512:5000)).level,2)
  for(let i=0;i<3;i++)assert.equal(step().level,2)
  const restored=Array.from({length:6},()=>step(pair(5000)))
  assert.deepEqual(restored.map(x=>x.level),[2,2,1,1,1,0])
  assert.deepEqual(restored[5].profile,base)
})
test('A04: loss and concealment are per track, static video is neutral, long gaps reset streaks',()=>{
  const machine=createVoicePriority()
  function sample(now,n,id='one'){
    return machine.sample(now,[{id,type:'inbound-rtp',kind:'audio',packetsLost:n*3,packetsReceived:n*97,
      totalSamplesReceived:n*1000,concealedSamples:n*45},{id:'v',type:'inbound-rtp',kind:'video',framesDecoded:1,totalInterFrameDelay:1}],base)
  }
  sample(0,0)
  const row=sample(2000,1)
  assert.equal(row.metrics.lossPct,3)
  assert.equal(row.metrics.concealedPct,4.5)
  assert.equal(row.metrics.frameGapMs,null)
  assert.equal(sample(4000,2,'two').level,0)
  assert.equal(sample(6000,3,'two').level,0)
  assert.equal(sample(8000,4,'two').level,1)
  machine.reset()
  const delay=now=>machine.sample(now,[pair(1000,350)],base)
  assert.equal(delay(2000).level,0)
  assert.equal(delay(16000).level,0)
  assert.equal(delay(18000).level,0)
  assert.equal(delay(20000).level,1)
})
test('A08: headset loss pauses all routes once, new tracks stay muted until manual confirmation',async t=>{
  const old=globalThis.HTMLMediaElement
  globalThis.HTMLMediaElement=class {async setSinkId(id){this.sinkId=id}}
  t.after(()=>{if(old) globalThis.HTMLMediaElement=old;else delete globalThis.HTMLMediaElement})
  const devices=new EventTarget(),els=[new HTMLMediaElement(),new HTMLMediaElement()]
  let list=['headset'], pauses=0
  devices.enumerateDevices=async()=>list.map(deviceId=>({kind:'audiooutput',deviceId}))
  const out=watchOutput({mediaDevices:devices,window:new EventTarget(),document:new EventTarget(),getElements:()=>els,pause:()=>pauses++,onChange(){}})
  assert(await out.select('headset'))
  assert(els.every(el=>el.sinkId==='headset'))
  list=[]
  await out.refresh()
  await out.refresh()
  assert.equal(pauses,1)
  assert(els.every(el=>el.muted))
  const more=new HTMLMediaElement()
  els.push(more)
  assert.equal(await out.apply(more),false)
  assert.equal(more.muted,true)
  list=['headset']
  await out.refresh()
  assert(els.every(el=>el.muted))
  assert(await out.select('default'))
  assert(els.every(el=>el.sinkId===''))
  out.dispose()
  assert.equal(await out.select('headset'),false)
})
test('A04: a capped estimate can recover after latency drops, never on bandwidth alone',()=>{
  for(const condition of ['healthy','loss','high-latency','unknown','insufficient']){
    const policy=createVoicePriority()
    let t=0
    function step(bw,rtt,loss){
      const rows=[pair(bw,rtt)]
      if(loss!=null)rows.push({id:'up',type:'remote-inbound-rtp',kind:'audio',fractionLost:loss})
      return policy.sample(t+=2000,rows,base).level
    }
    for(let i=0;i<6;i++)step(210,155,.03)
    const levels=[155,192,200,450,480,580].map(bw=>step(condition==='insufficient'?90:bw,
      condition==='high-latency'?150:15,condition==='unknown'?null:condition==='loss'?.04:0))
    assert.deepEqual(levels,condition==='healthy'?[2,1,1,1,1,0]:[2,2,2,2,2,2],condition)
    if(condition==='healthy'){
      assert.equal(step(400,75,.08),0)
      assert.equal(step(400,75,.08),1)
    }
  }
})

test('A07: ten synthetic speech, music and notification sequences each, plus sustained feedback controls',()=>{
  for(let i=0;i<10;i++){
    for(const category of ['speech','music','beep','feedback']){
      const detector=createFeedbackRisk()
      let alerts=0
      for(let t=0;t<40;t++){
        const note=330+i*61
        const frame={
          id:'test',playing:true,rms:.12,peak:.45,
          peakHz:category==='speech'?160+((t+i)%4)*72:note,
          peakToMedian:category==='music'?20+i:185
        }
        if(category==='beep'&&t>=2+i%5)Object.assign(frame,{peak:0,rms:0,peakHz:0,peakToMedian:0})
        if(detector.push(frame,100).alert)alerts++
      }
      assert.equal(alerts>0,category==='feedback',category+' '+i)
    }
  }
})

test('A04: clean ICE recovery can precede RTCP, a quiet sender does not oscillate',()=>{
  const policy=createVoicePriority()
  let t=0
  const step=(bw,path,remote,loss=0)=>policy.sample(t+=2000,[pair(bw,path),{
    id:'up',type:'remote-inbound-rtp',kind:'audio',fractionLost:loss,roundTripTime:remote/1000
  }],base).level
  for(let i=0;i<6;i++)step(220,155,155,.04)
  for(let i=0;i<4;i++)assert.equal(step(210,5,320),2)
  assert.equal(step(220,5,160),2)
  assert.equal(step(250,5,150),1)
  assert.equal(step(330,5,10),1)
  assert.equal(step(400,5,10),1)
  assert.equal(step(450,5,10),0)
  for(let i=0;i<16;i++)assert.equal(step(380,5,10),0)
  for(let i=0;i<3;i++)assert.equal(step(1000,5,10),0)
  assert.equal(step(330,5,10),0)
  assert.equal(step(330,5,10),1)
})

test('A04: low-content share tolerates a short estimate spike and moderate jitter after probing',()=>{
  const policy=createVoicePriority()
  let t=0,n=0,hidden=0
  function step(kbps,rtt,concealed=0){
    n++
    hidden+=concealed
    return policy.sample(t+=2000,[pair(kbps,rtt),{
      id:'in',type:'inbound-rtp',kind:'audio',packetsLost:0,packetsReceived:n*100,
      totalSamplesReceived:n*1000,concealedSamples:hidden
    }],base).level
  }
  for(let i=0;i<6;i++)step(210,155,60)
  assert.deepEqual([180,250,155,130,225,145].map(b=>step(b,15)),[2,1,1,1,1,0])
  assert.equal(step(950,15),0)
  assert.equal(step(440,15,26),0)
  assert.equal(step(380,15),0)
  assert.equal(step(440,15,52),0)
  assert.equal(step(440,15),0)
  assert.equal(step(170,15,50),0)
  assert.equal(step(170,15,50),1)
  assert.deepEqual([330,380,440].map(b=>step(b,15)),[1,1,0])
})
