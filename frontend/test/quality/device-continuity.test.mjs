import assert from 'node:assert/strict'
import test from 'node:test'
import {watchDevicePeers} from '../browser/device-continuity.cjs'

function peer(){
  return Object.assign(new EventTarget(),{connectionState:'connected',iceConnectionState:'completed'})
}

test('device continuity: a brief ICE or peer outage survives recovery before the next sample',()=>{
  for(const [field,event] of [['iceConnectionState','iceconnectionstatechange'],['connectionState','connectionstatechange']]){
    const page={pcs:[peer(),peer()]}
    watchDevicePeers(page)
    const pc=page.pcs[1]
    assert.equal(page.devicePeerProblem(),null)
    pc[field]='disconnected'
    pc.dispatchEvent(new Event(event))
    pc[field]='connected'
    pc.dispatchEvent(new Event(event))
    assert.match(page.devicePeerProblem(),/disconnected/)
  }
})

test('device continuity: reject silent close, swapped peers, and a new connection after baseline',()=>{
  for(const change of [
    page=>{page.pcs[0].connectionState='closed'},
    page=>{page.pcs[0]=peer()},
    page=>page.pcs.push(peer())
  ]){
    const page={pcs:[peer()]}
    watchDevicePeers(page)
    change(page)
    assert.ok(page.devicePeerProblem())
  }
})

test('device continuity: require an active baseline and ignore previously closed peers',()=>{
  const closed=Object.assign(peer(),{connectionState:'closed'})
  for(const pcs of [[],[closed],[Object.assign(peer(),{connectionState:'failed'})]]){
    const page={pcs}
    watchDevicePeers(page)
    assert.ok(page.devicePeerProblem())
  }
  const page={pcs:[closed,peer()]}
  watchDevicePeers(page)
  assert.equal(page.devicePeerProblem(),null)
})
