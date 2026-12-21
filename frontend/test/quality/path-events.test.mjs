import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import {serverEvents,observePath} from './path-events.cjs'

test('local SFU evidence follows each seat across reconnects without exporting log text',()=>{
  const server=serverEvents(Date.now())
  server.line('Room 123: participant local50 (peer-deadbeef) joined, total: 50')
  server.line('Peer peer-deadbeef connection=disconnected ice=disconnected dtls=connected pair=host/udp->host/udp')
  server.line('Peer peer-deadbeef WebSocket error: private reason')
  server.line('Room 123: participant local50 (peer-aabbccdd) joined, total: 50')
  server.line('Room 123: participant local50 (peer-deadbeef) left, total: 50')
  server.line('Peer peer-deadbeef WebSocket error: late')
  server.line('Peer peer-aabbccdd connection=connected ice=connected dtls=connected pair=none->none')
  assert.deepEqual(server.forSeat(50).map(e=>e.slice(1)),[
    ['joined'],['path','disconnected','disconnected','connected'],['ws-error'],
    ['joined'],['left'],['path','connected','connected','connected']
  ])
  assert.deepEqual(server.forSeat(49),[])
})

test('browser trace distinguishes ICE, socket and lifecycle signals and drops sensitive fields',()=>{
  const window=new EventTarget(),document=new EventTarget()
  const scope={window,document,performance,WebSocket:EventTarget,RTCPeerConnection:EventTarget}
  vm.runInNewContext('('+observePath.toString()+')(Date.now())',scope)
  const ws=new window.WebSocket('ws://example.invalid/sfu/ws?ticket=private')
  window.__sfu={ws}
  const pc=new window.RTCPeerConnection()
  ws.readyState=1
  ws.dispatchEvent(new Event('open'))
  Object.assign(pc,{iceConnectionState:'disconnected',connectionState:'connected',signalingState:'stable'})
  pc.dispatchEvent(new Event('iceconnectionstatechange'))
  document.dispatchEvent(new Event('freeze'))
  document.dispatchEvent(new Event('resume'))
  ws.dispatchEvent(Object.assign(new Event('close'),{code:1006,wasClean:false,reason:'private'}))
  const trace=JSON.parse(JSON.stringify(window.testPath))
  assert.deepEqual(trace.map(e=>e[2]),['document','ws-open','ice','freeze','resume','ws-close'])
  assert.deepEqual(trace[2].slice(3),['disconnected','connected','stable',1])
  assert.deepEqual(trace.at(-1).slice(3),[1006,0])
  assert(!JSON.stringify(trace).includes('private'))
  for(let i=0;i<50;i++)document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(window.testPath.length,24)
})
