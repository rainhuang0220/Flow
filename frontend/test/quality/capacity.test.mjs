import {test} from 'node:test'
import assert from 'node:assert/strict'
import {eligible,waitForCapacity} from './capacity.cjs'

const healthy={one:20,five:25,cpus:10,free:46,pressure:1}
test('capacity: require both load windows, normal pressure and headroom for the room',()=>{
  for(const seats of [2,8,20,50]){
    assert(eligible(healthy,seats))
    for(const changed of [{pressure:2},{one:26},{five:31},{free:34},{free:NaN},{cpus:0}])
      assert(!eligible({...healthy,...changed},seats))
  }
  assert(eligible({...healthy,free:35},8))
  assert(!eligible({...healthy,free:39},20))
  assert(eligible({...healthy,free:40},20))
  assert(!eligible({...healthy,free:44},50))
})

test('capacity: a busy or unreadable probe resets the three consecutive samples',async()=>{
  const sequence=[false,true,true,false,true,true,undefined,true,true,true]
  let waits=0
  const sample=await waitForCapacity(20,seats=>{
    assert.equal(seats,20)
    assert(sequence.length)
    return {ready:sequence.shift()}
  },async ms=>{
    assert.equal(ms,60000)
    waits++
  })
  assert.equal(waits,9)
  assert.equal(sample.ready,true)
})

test('capacity: isolated wakeups cannot accumulate three consecutive healthy checks',async()=>{
  const times=[0,60000,45*60000,61*60000,80*60000,81*60000,82*60000]
  let i=0
  await waitForCapacity(20,()=>({ready:true}),async()=>{},()=>{
    assert(i<times.length)
    return times[i++]
  })
  assert.equal(i,times.length)
})
