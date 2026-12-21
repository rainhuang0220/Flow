import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {syncSources} from './publisher-map.cjs'

function seat(id,peer){
  const sfu={localPeerId:peer}
  const page={calls:0,evaluate(fn){
    this.calls++
    return runInNewContext('('+fn.toString()+')()',{window:{__sfu:sfu}})
  }}
  return {id,page,sfu}
}

test('rejoin: keep the seat, refresh its audio source and retain the interruption',async()=>{
  const [a,b,c]=[seat(1,'a'),seat(2,'b'),seat(3,'c')]
  const room=[a,b,c]
  assert(await syncSources(room,false))
  assert.deepEqual(a.sources,[{id:2,peer:'b'}])
  assert.deepEqual(c.sources,[{id:1,peer:'a'},{id:2,peer:'b'}])
  b.sfu.localPeerId='new'
  assert(await syncSources(room,false))
  assert.deepEqual(a.sources,[{id:2,peer:'new'}])
  assert.deepEqual(b.sources,[{id:1,peer:'a'}])
  assert.deepEqual(c.sources,[...b.sources,...a.sources])
  assert(await syncSources(room,false))
  assert.equal(b.publisherChanged,true)
  assert(!a.publisherChanged)
  assert.deepEqual(room.map(s=>s.page.calls),[3,3,0])
})

test('ambiguous or absent peer identities do not attribute a stream to two seats',async()=>{
  const room=[seat(1,'a'),seat(2,'a'),seat(3,'c')]
  assert.equal(await syncSources(room,false),false)
  assert.deepEqual(room[2].sources,[{id:1,peer:null},{id:2,peer:null}])
  room[1].sfu.localPeerId=undefined
  assert.equal(await syncSources(room,false),false)
  assert.deepEqual(room[2].sources,[{id:1,peer:'a'},{id:2,peer:null}])
})

test('hosted: only the designated speaker is queried',async()=>{
  const host=seat(1,'main')
  const listener={id:2,page:{evaluate:()=>assert.fail('queried listener')}}
  assert(await syncSources([host,listener],true))
  assert.deepEqual(host.sources,[])
  assert.deepEqual(listener.sources,[{id:1,peer:'main'}])
})

test('detached publisher fails the whole sample and identifies the source before cleanup',async()=>{
  const a=seat(1,'a'),b=seat(2,'b')
  const failure=new Error('Attempted to use detached Frame')
  a.page.evaluate=async()=>{throw failure}
  a.page.isClosed=()=>false
  await assert.rejects(syncSources([a,b],false),error=>{
    assert.equal(error.publisherSeat,1)
    assert.equal(error.pageClosed,false)
    assert.equal(error.cause,failure)
    return true
  })
  assert.equal(a.sources,undefined)
  assert.equal(b.sources,undefined)
})
