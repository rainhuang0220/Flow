import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {collectAt,progress,summarize,sampleProblems} from './summarize.mjs'
const spec={seats:2,ticks:4,share:true,background:true,hosted:false}
const read=name=>readFileSync(new URL('../../../docs/product/meeting-quality-data/'+name+'.jsonl',import.meta.url),'utf8').trim().split('\n').map(JSON.parse)
test('soak: both modes, complete ticks and resource release required',()=>{
  assert(summarize(read('hosted-smoke'),{...spec,hosted:true}).ok)
  assert(summarize(read('smoke'),spec).ok)
  for(const mutate of [r=>r.pop(),r=>r.splice(2,1),r=>r[3]=r[1],r=>r[0].audio=0,r=>r[3].video=r[1].video,
    r=>r[3].joins=2,r=>r[1].heap=NaN,r=>r[3].hidden=0,r=>r[8].live++,r=>r[9].workers++,r=>r.at(-1).failed=true]){
    const rows=read('smoke')
    mutate(rows)
    assert(!summarize(rows,spec).ok)
  }
})
test('soak: compute hourly and final growth per seat independent of reported growth',()=>{
  const [first]=read('smoke')
  const rows=Array.from({length:180},(_,i)=>({...first,tick:i+1,elapsedMs:(i+1)*60000,heap:1000,audio:i+1}))
  rows.push({seat:1,exit:1,live:0,timers:3,baseline:4,workers:0},{seats:1,hosted:false,smoke:false,failed:false})
  const run=()=>summarize(rows,{...spec,seats:1,ticks:180})
  assert(run().ok)
  rows[8].elapsedMs+=60000
  assert(!run().ok)
  rows[8].elapsedMs-=60000
  for(const n of [75,135,180]){
    rows[n-1].heap=1151
    assert(!run().ok)
    rows[n-1].heap=1150
    assert(run().ok)
  }
})

const features=['captions','board','notebook']
const enhanced={...spec,strict:true,extras:features}
function v2(){
  return read('smoke').map(row=>{
    if(row.exit)return {...row,v:2,openPeers:0}
    if(row.tick)return {...row,v:2,joins:1,continuity:{offline:0,interruptions:0},browserCpuPercent:150,
      audioBySeat:{[3-row.seat]:row.audio},workers:1,captions:1,board:1,notebook:1,speech:{sent:3,done:2,errors:0}}
    return {...row,v:2,extras:[...features]}
  })
}

test('soak: live diagnostics include the latest seat without signing off an unfinished run',()=>{
  const rows=v2().slice(0,3)
  rows[2].freezeSeconds=7
  assert.equal(progress(rows,enhanced).maxFreezeSeconds,7)
  assert.deepEqual(progress(rows,enhanced).problems,[])
  assert.equal(summarize(rows,enhanced).ok,false)
  rows[2].audioBySeat=rows[0].audioBySeat
  assert.deepEqual(progress(rows,enhanced).problems,['audio stalled from 2 seat=1 tick=2'])
  assert.equal('ok' in progress(v2(),enhanced),false)
})

test('soak: retain startup freeze and verify first-minute progress against the pre-clock sample',()=>{
  const rows=v2()
  const receiver=rows[1]
  Object.assign(receiver,{initialVideo:receiver.video-1,initialFreezeSeconds:48,freezeSeconds:49})
  assert.equal(progress(rows.slice(0,2),enhanced).maxFreezeSeconds,49)
  assert.deepEqual(progress(rows.slice(0,2),enhanced).problems,[])
  receiver.initialVideo=receiver.video
  assert.match(progress(rows.slice(0,2),enhanced).problems[0],/video stalled/)
  receiver.initialVideo--
  delete receiver.initialFreezeSeconds
  assert.match(progress(rows.slice(0,2),enhanced).problems[0],/invalid media baseline/)
})

test('soak: historical aggregate reports carry a coverage marker and cannot pass as a new run',()=>{
  const rows=read('smoke')
  assert.equal(summarize(rows,spec).coverage,'legacy-aggregate')
  assert.equal(summarize(rows,enhanced).ok,false)
  assert.equal(summarize(v2(),enhanced).coverage,'per-publisher')
  assert.equal(summarize(v2(),enhanced).ok,true)
})

test('soak: compare only collected heap checkpoints and reject missing GC evidence',()=>{
  const at=n=>Array.from({length:n},(_,i)=>i+1).filter(t=>collectAt(t,n))
  assert.deepEqual(at(90),[15,75,90])
  assert.deepEqual(at(180),[15,75,135,180])
  assert.deepEqual(at(4),[1,4])
  const rows=v2()
  rows.at(-1).gcPolicy='checkpoints'
  assert(!summarize(rows,enhanced).ok)
  for(const r of rows)if(r.tick)r.gc=collectAt(r.tick,4)
  assert(summarize(rows,enhanced).ok)
  rows[0].gc=false
  assert.match(summarize(rows,enhanced).problems[0],/incorrect GC checkpoint/)
})

test('soak: browser offline events and peer interruptions have distinct diagnoses',()=>{
  for(const [continuity,expected] of [
    [{offline:1,interruptions:0},['browser offline']],
    [{offline:0,interruptions:1},['peer connection interrupted']],
    [{offline:1,interruptions:1},['browser offline','peer connection interrupted']],
    [{offline:0},['invalid continuity evidence']]
  ]){
    const rows=v2()
    rows[2].continuity=continuity
    const reasons=expected.map(reason=>reason+' seat=1 tick=2')
    assert.deepEqual(progress(rows,enhanced).problems,reasons)
    const result=summarize(rows,enhanced)
    assert.equal(result.ok,false)
    assert.deepEqual(result.problems,reasons)
  }
})

test('soak: missing signals, transitory disconnects, partial workloads and leaked peers are failures',()=>{
  for(const mutate of [
    r=>delete r[0].v,r=>delete r[0].joins,r=>r[2].continuity.offline++,r=>r[4].continuity.interruptions++,
    r=>r[2].publisherChanged=true,
    r=>delete r[0].continuity,r=>delete r[0].browserCpuPercent,r=>r[0].audioBySeat={},r=>r[2].audioBySeat=r[0].audioBySeat,
    r=>r[0].board=0,r=>r[0].notebook=0,r=>r[0].captions=0,r=>r[0].workers=0,r=>delete r[0].speech,
    r=>r[0].speech.done=0,r=>r[0].speech.errors++,r=>r[0].speech.done=4,r=>r[8].openPeers++,r=>r.at(-1).extras.pop()
  ]){
    const rows=v2()
    mutate(rows)
    assert.equal(summarize(rows,enhanced).ok,false,mutate.toString())
  }
})

test('soak: no packet claims from a disconnected peer with unavailable stats',()=>{
  const rows=v2()
  const sample=rows[3]
  Object.assign(sample,{connected:0,lost:1,audio:0,video:0,audioBySeat:{1:0}})
  assert.deepEqual(sampleProblems(sample,rows[1],enhanced),['connection or visibility','media stats unavailable'])
  assert.equal(summarize(rows,enhanced).ok,false)
  const unavailable={...sample,lost:null,audio:null,video:null,freezeSeconds:null,audioBySeat:null}
  assert.deepEqual(sampleProblems(unavailable,rows[1],enhanced),['connection or visibility','media stats unavailable'])
  assert(sampleProblems({...unavailable,seat:1,board:0},rows[0],{...enhanced,extras:['board'],strict:true}).includes('board inactive'))
  sample.connected=1
  sample.lost=0
  assert.deepEqual(sampleProblems(sample,rows[1],enhanced),['audio stalled','video stalled','audio stalled from 1'])
})

test('soak: startup diagnostics keep the actual stage and seat',()=>{
  const result=summarize([{v:2,stage:'home',seat:3,error:'detached frame'}],enhanced)
  assert.equal(result.ok,false)
  assert.match(result.problems[0],/home detached frame seat=3/)
})

test('soak: recomputing a log rejects a leaked interval even at the same timer count',()=>{
  const rows=v2()
  Object.assign(rows[8],{baseline:3,timers:3,baselineIntervals:2,intervals:2})
  assert.equal(summarize(rows,enhanced).ok,true)
  rows[8].intervals=3
  assert.deepEqual(summarize(rows,enhanced).problems,['exit resources seat=1'])
  delete rows[8].intervals
  assert.equal(summarize(rows,enhanced).ok,false)
})

test('soak: a missed minute is attributed to the room, not the previous seat',()=>{
  const rows=v2().slice(0,4)
  const err={v:2,stage:'sample',error:'Error',message:'missed a full sampling interval'}
  for(const marker of [{...err,seat:2},{...err,attemptedTick:3}]){
    const result=summarize([...rows,marker],enhanced)
    assert.equal(result.ok,false)
    assert.equal(result.problems[0],'missed sampling interval tick=3')
  }
  const error={v:2,stage:'sample',error:'ProtocolError',seat:1,attemptedTick:3}
  assert.equal(summarize([...rows,error],enhanced).problems[0],'sample ProtocolError seat=1 tick=3')
})

test('soak: another active microphone cannot conceal a stalled or missing publisher',()=>{
  const [a,b]=v2()
  const prev={...b,seat:3,audio:20,audioBySeat:{1:10,2:10}}
  const row={...prev,tick:2,elapsedMs:10000,audio:30,video:b.video+1,audioBySeat:{1:20,2:10}}
  const run=()=>sampleProblems(row,prev,enhanced)
  assert.deepEqual(run(),['audio stalled from 2'])
  row.audioBySeat={1:20}
  assert.deepEqual(run(),['audio stalled from 2'])
  row.audioBySeat={1:20,2:11}
  assert.deepEqual(run(),[])
  assert.deepEqual(sampleProblems({...a,audio:0,audioBySeat:{}},null,{...enhanced,hosted:true}),[])
})

test('soak: successful recognizer output must keep advancing during full-minute samples',()=>{
  const [first]=v2()
  const next={...first,tick:2,elapsedMs:120002,audio:first.audio+1,audioBySeat:{2:first.audio+1}}
  const run=()=>sampleProblems(next,first,{...enhanced,ticks:90})
  assert.deepEqual(run(),['caption inference stalled'])
  next.speech={sent:5,done:3,errors:0}
  assert.deepEqual(run(),[])
})
