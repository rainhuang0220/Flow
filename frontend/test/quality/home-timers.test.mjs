import test from 'node:test'
import assert from 'node:assert/strict'
import {measureHome,timerProblem} from './home-timers.cjs'

const ready={visible:true,online:true,timers:3,intervals:2}
const noWait=async()=>{}

test('home timers: a hidden or offline page is not a baseline',async()=>{
  for(const state of [{visible:false},{online:false}]){
    const read=async()=>({...ready,...state,timers:2})
    await assert.rejects(measureHome(read,noWait),/unstable home timers/)
  }
})

test('home timers: a late timeout restarts the observation window',async()=>{
  let calls=0
  const read=async()=>++calls<=3?{...ready,timers:2}:ready
  assert.deepEqual(await measureHome(read,noWait),ready)
  assert.equal(calls,8)
  const oscillating=async()=>({...ready,timers:2+calls++%2})
  await assert.rejects(measureHome(oscillating,noWait),/unstable home timers/)
})

test('home timers: timer leaks cannot hide behind a different timer kind',()=>{
  const row={baseline:3,baselineIntervals:2,timers:3,intervals:2}
  assert.equal(timerProblem(row),false)
  for(const change of [{timers:4},{intervals:3},{intervals:1},{baselineIntervals:undefined},{intervals:NaN}]){
    assert.equal(timerProblem({...row,...change}),true)
  }
  assert.equal(timerProblem({baseline:2,timers:3}),true)
  assert.equal(timerProblem({baseline:4,timers:3}),false)
})
