import {timerProblem} from './home-timers.cjs'

// Version 2 keeps per-publisher packet counts and observes the requested workload.
// Old samples remain readable, with explicitly limited evidence.
const numeric=(r,keys)=>keys.every(k=>Number.isFinite(r?.[k])&&r[k]>=0)
const counter=n=>Number.isSafeInteger(n)&&n>=0
export const coverage=rows=>rows.some(r=>r?.v===2)?'per-publisher':'legacy-aggregate'
export function collectAt(tick,ticks){
  const first=ticks===4?1:15
  return tick===ticks||(tick>=first&&(tick-first)%60===0)
}

export function sampleProblems(r,prev,{hosted,share,background,ticks,extras=[],strict=false}) {
  const problems=[]
  const {seat:id,tick}=r
  const hasMedia=r.connected===1
  if(!numeric(r,['elapsedMs','heap','taskRatio','tracks','workers','receivers','timers'])||
     (hasMedia&&!numeric(r,['freezeSeconds','audio','video']))||
     r.heap<=0||r.elapsedMs<(ticks===4?5000:60000)*tick-50)problems.push('invalid sample')
  if(ticks>4 && r.elapsedMs>=(tick+1)*60000)problems.push('missed sampling interval')
  if(r.connected!==1||r.meeting!==1||r.lost!==0||background&&r.hidden!==1)problems.push('connection or visibility')
  if((strict||'joins' in r) && r.joins!==1)problems.push('connection replaced')
  if(r.publisherChanged)problems.push('publisher identity changed')
  if(strict||'continuity' in r){
    // A browser offline event need not interrupt a loopback peer. Both fail
    // the continuity check, but only report the signals actually observed.
    const {offline,interruptions}=r.continuity??{}
    if(!counter(offline)||!counter(interruptions))problems.push('invalid continuity evidence')
    if(counter(offline)&&offline>0)problems.push('browser offline')
    if(counter(interruptions)&&interruptions>0)problems.push('peer connection interrupted')
  }
  // The sampler only reads RTP counters on a connected peer. Older logs
  // contain zero placeholders when disconnected, not measured packet counts.
  if(!hasMedia)problems.push('media stats unavailable')
  if(hasMedia&&(!hosted||id!==1)&&r.audio<=(prev?.audio??0))problems.push('audio stalled')
  if('initialVideo' in r||'initialFreezeSeconds' in r){
    if(tick!==1||!counter(r.initialVideo)||!numeric(r,['initialFreezeSeconds'])||
      (hasMedia&&r.initialFreezeSeconds>r.freezeSeconds))problems.push('invalid media baseline')
  }
  if(hasMedia&&share&&id!==1&&r.video<=(prev?.video??r.initialVideo??0))problems.push('video stalled')
  if(!strict)return problems
  if(r.v!==2||!numeric(r,['browserCpuPercent']))problems.push('missing v2 evidence')
  // The aggregate can keep rising while one speaker is inaudible.
  for(const speaker of hosted?[1]:[1,2]){
    if(!hasMedia||speaker===id)continue
    const current=r.audioBySeat?.[speaker], prior=prev?.audioBySeat?.[speaker]??0
    if(!counter(current)||current<=prior)problems.push('audio stalled from '+speaker)
  }
  if(id===1){
    if(extras.includes('board')&&r.board!==1)problems.push('board inactive')
    if(extras.includes('notebook')&&r.notebook!==1)problems.push('notebook inactive')
    if(extras.includes('captions')){
      const s=r.speech, last=prev?.speech
      if(r.captions!==1||r.workers<1||!counter(s?.sent)||!counter(s?.done)||s.errors!==0||
        s.done<1||s.done>s.sent||last&&(s.sent<last.sent||s.done<last.done||ticks>4&&s.done===last.done))
        problems.push('caption inference stalled')
    }
  }
  return problems
}

// Keep the provisional view separate. Even a complete log without its process
// exit status must never give the caller a pass verdict.
export function progress(rows,options) {
  const {problems,maxGrowth,maxFreezeSeconds,maxHeapBytes}=inspect(rows,options,false)
  return {problems,maxGrowth,maxFreezeSeconds,maxHeapBytes}
}

export function summarize(rows,options) {
  return inspect(rows,options,true)
}

function inspect(rows,options,finished) {
  const {seats,ticks,hosted,extras=[]}=options
  const scope=coverage(rows)
  const strict=options.strict||scope==='per-publisher'
  const checkpointGC=rows.some(r=>r?.gc!==undefined || r?.gcPolicy==='checkpoints')
  const problems=[]
  const previous=new Map(), baseline=new Map(), exits=new Set()
  let maxGrowth=null,maxFreezeSeconds=0,maxHeapBytes=0
  for(const [index,r] of rows.entries()){
    const id=r?.seat, tick=r?.tick
    const at=r?.attemptedTick??tick
    const fail=why=>problems.push(why+(id?' seat='+id:'')+(at?' tick='+at:''))
    if(r?.stage && r?.error){
      // A missed wall-clock deadline before sampling belongs to the entire
      // room. Older logs still have the last seat of the previous minute.
      if(r.stage==='sample' && r.message==='missed a full sampling interval'){
        const expected=r.attemptedTick??((rows[index-1]?.tick??0)+1)
        problems.push('missed sampling interval tick='+expected)
      }else{
        fail(r.stage+' '+r.error)
      }
      continue
    }
    if(index===rows.length-1 && (finished || r?.seats!==undefined)){
      if(r?.seats!==seats||r?.hosted!==hosted||r?.smoke!==(ticks===4)||r?.failed!==false)fail('missing or failed final')
      if(strict&&(r?.v!==2||!Array.isArray(r.extras)||r.extras.length!==extras.length||extras.some(k=>!r.extras.includes(k))))
        fail('unexpected workload')
      continue
    }
    if(!Number.isInteger(id)||id<1||id>seats){fail('invalid seat');continue}
    const prev=previous.get(id)
    if(r.exit===1){
      if(exits.has(id)||prev?.tick!==ticks)fail('duplicate or premature exit')
      if(!numeric(r,['live','timers','workers','baseline'])||r.live||r.workers||timerProblem(r)||
        strict&&(r.v!==2||r.openPeers!==0))fail('exit resources')
      exits.add(id)
      continue
    }
    if(exits.has(id)||tick!==(prev?.tick??0)+1||tick>ticks)fail('out of sequence')
    if(checkpointGC && r.gc!==collectAt(tick,ticks))fail('incorrect GC checkpoint')
    sampleProblems(r,prev,{...options,strict}).forEach(fail)
    if(r.connected===1)maxFreezeSeconds=Math.max(maxFreezeSeconds,r.freezeSeconds)
    maxHeapBytes=Math.max(maxHeapBytes,r.heap)
    if(tick===15)baseline.set(id,r.heap)
    if(ticks>15 && tick>15 && (tick===ticks||(tick-15)%60===0)){
      const growth=r.heap/baseline.get(id)-1
      if(!Number.isFinite(growth)||growth>0.15)fail('heap growth')
      maxGrowth=Math.max(maxGrowth??growth,growth)
    }
    previous.set(id,r)
  }
  if(finished&&(exits.size!==seats||rows.length!==seats*(ticks+1)+1))problems.push('incomplete run')
  return {ok:finished&&!problems.length,coverage:scope,problems,maxGrowth,maxFreezeSeconds,maxHeapBytes}
}
