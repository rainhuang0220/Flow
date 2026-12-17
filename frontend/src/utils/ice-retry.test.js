import test from 'node:test'
import assert from 'node:assert/strict'
import { canRetryDirect, unansweredHostChecks, watchInitialIce } from './ice-retry.js'

const config = { iceServers: [{urls: ['stun:one', 'stuns:two']}] }
const pair = { type: 'candidate-pair', state: 'in-progress', requestsSent: 6, responsesReceived: 0, remoteCandidateId: 'sfu' }
function report(...pairs) {
  const m = new Map([['sfu', {type:'remote-candidate', candidateType:'host', protocol:'udp'}]])
  pairs.forEach((p,i) => m.set(i,p))
  return m
}

test('never replace TURN, mixed, empty or relay-only configuration', () => {
  assert(canRetryDirect(config))
  for (const x of [undefined, {}, {iceServers:[]}, { ...config, iceTransportPolicy:'relay' },
    {iceServers:[{urls:['stun:one','turns:two']}]}, {iceServers:[{urls:'turn:relay'}]},
    {iceServers:[{urls:'STUN:one'}, {urls:'TURN:two'}]}]) assert(!canRetryDirect(x))
})
test('require repeated unanswered UDP checks to a host with no successful alternative', () => {
  assert(unansweredHostChecks(report(pair)))
  for (const more of [{requestsReceived:1},{responsesReceived:1},{nominated:true},{bytesReceived:1},{state:'succeeded'}]) {
    assert(!unansweredHostChecks(report(pair,{...pair,...more})))
  }
  assert(!unansweredHostChecks(report({...pair,requestsSent:2})))
  assert(!unansweredHostChecks(report({...pair,remoteCandidateId:'other'})))
})
test('one attempt only, ignores late stats after ICE connects or meeting closes', async () => {
  for (const action of ['connect','cancel','retry','missing']) {
    const pc = new EventTarget()
    let finish, tick, n=0
    pc.getStats = () => new Promise((resolve,reject) => { finish=action==='missing'?reject:resolve })
    const stop = watchInitialIce(pc,()=>n++,{setTimeout(f){tick=f;return 1},clearTimeout(){}})
    pc.iceConnectionState='checking'
    pc.dispatchEvent(new Event('iceconnectionstatechange'))
    const done=tick()
    if(action==='cancel')stop()
    if(action==='connect'){
      pc.iceConnectionState='connected'
      pc.dispatchEvent(new Event('iceconnectionstatechange'))
    }
    finish(report(pair))
    await done
    assert.equal(n,action==='retry'?1:0)
    stop()
    await tick()
    assert.equal(n,action==='retry'?1:0)
  }
})
