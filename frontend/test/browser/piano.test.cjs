// node --test test/browser/piano.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const read = file => fs.readFileSync(path.join(__dirname, '../../design', file), 'utf8')
const pieces = vm.runInNewContext(read('piano/scores.js')+';pianoScores')
const bank = vm.runInNewContext(read('piano/bank.js')+';pianoKeys')

test('all three offline scores have playable notes and cues at real onsets',()=>{
  assert.equal(pieces.length,3)
  for(const piece of pieces) {
    assert(piece.duration>=180000 && piece.duration<=600000)
    const onsets=new Set()
    let last=-1, lastJump=-3000, afterRing=false
    const bassCount={satie:65,chopin:1154,debussy:700}
    assert.equal(piece.notes.filter(n=>n[4]===1).length,bassCount[piece.id])
    for(const [time,key,length,velocity,hand] of piece.notes){
      assert(hand===0 || hand===1)
      assert(time>=last && time+length<=piece.duration && length>0)
      assert(velocity>0 && velocity<=127)
      assert(bank[Math.round(key/3)*3])
      onsets.add(time)
      last=time
    }
    last=-500
    let previousHead=-500
    for(const [lift,heads] of piece.cues) {
      const time=piece.notes[heads[0][0]][0]
      assert(time-last>=(afterRing ? 1050 : 515))
      afterRing=lift>0
      last=time
      if(lift) {
        assert(time-lastJump>=1750 && lift>=60 && lift<=115)
        lastJump=time
      }
      assert(heads.length>=1 && heads.length<=3)
      for(const [event,step,value] of heads){
        const [at]=piece.notes[event]
        assert(onsets.has(at) && at-previousHead>=155)
        assert(Math.abs(step)<=4 && [2,4,8].includes(value))
        assert.equal(piece.notes[event][4],0,'every gesture belongs to the right hand')
        assert(!piece.notes.slice(event+1,event+8).some(n=>n[0]===at && !n[4]))
        previousHead=at
      }
    }
    assert(piece.cues.some(([lift])=>lift) && piece.cues.some(([lift])=>!lift))
  }
})

test('silent fallback follows speed and pause, completes shuffle bags without repeats',()=>{
  let now=0
  const context={pianoScores:pieces,performance:{now:()=>now},window:{requestIdleCallback(){}},
    document:{body:{classList:{toggle(){}}}}, $:()=>({setAttribute(){}})}
  const factory=vm.runInNewContext(read('piano.js')+';createPiano',context)
  const titles=[]
  const piano=factory('debussy',piece=>titles.push(piece.id))
  piano.run(true)
  piano.advance(1)
  now+=1090
  piano.advance(1)
  assert.equal(piano.time,1000)
  now+=500
  piano.advance(2)
  assert.equal(piano.time,2000)
  piano.run(false)
  now+=12000
  piano.advance(1)
  piano.run(true)
  piano.advance(1)
  assert.equal(piano.time,2000)
  for(let i=0;i<100;i++){
    now+=pieces.find(s=>s.id===titles.at(-1)).duration-550-piano.time+1
    piano.advance(1)
  }
  assert.equal(titles[0],'debussy')
  assert.equal(titles.length,101)
  for(let i=0;i<titles.length-1;i++)assert.notEqual(titles[i],titles[i+1])
  for(let i=0;i<99;i+=3)assert.equal(new Set(titles.slice(i,i+3)).size,3)
})

test('manual and automatic transitions take seven playing seconds even while accelerating',()=>{
  for(const manual of [true,false]){
    let now=0, joins=0, world=0
    const context={pianoScores:pieces,performance:{now:()=>now},window:{requestIdleCallback(){}},
      document:{body:{classList:{toggle(){}}}}}
    const factory=vm.runInNewContext(read('piano.js')+';createPiano',context)
    const piano=factory('chopin',(_,groups,offset)=>{if(offset)joins++;world+=offset})
    piano.run(true)
    piano.advance(1)
    now=90+(manual ? 3000 : pieces.find(p=>p.id==='chopin').duration-550-3500)
    piano.advance(1)
    if(manual)piano.next()
    const start=piano.time
    assert.equal(piano.swell,0)
    for(let ms=10;ms<=7000;ms+=10) {
      if(ms===2400){
        piano.run(false)
        now+=30000
        piano.run(true)
        piano.advance(2)
      }
      now+=10
      piano.advance(2)
      assert.equal(world+piano.time-start,ms)
      assert.equal(joins,Number(ms>=3500))
      const x=1-Math.abs(ms-3500)/3500
      assert(Math.abs(piano.swell-x*x*(3-2*x))<1e-8)
    }
    assert.equal(piano.swell,0)
  }
})

async function simulate(play) {
  // Keep the same audio device for the last and first attacks at a seam.
  for(const latency of [.024,.232,.005])await performanceAtLatency(play,latency)
}

async function performanceAtLatency(play,latency) {
  let activeStrikes
  let clock
  const node=()=>({
    connect(other){this.output=other;return other},
    gain:{setTargetAtTime(){}}, knee:{}, threshold:{}, ratio:{}, attack:{}, release:{},
    pan:{}, playbackRate:{}, stop(){},
    start(t,offset){
      assert(Math.abs(offset-.034)<1e-6)
      activeStrikes.push([t+.008+clock.outputLatency,this.buffer.key,this.playbackRate.value])
    }
  })
  class AudioClock {
    constructor(){clock=this;this.currentTime=0;this.outputLatency=.024;this.sampleRate=8000}
    resume(){return Promise.resolve()}
    suspend(){return Promise.resolve()}
    createBuffer(){return {getChannelData:()=>new Float32Array(10000)}}
    decodeAudioData(buffer){
      const data=new Float32Array(80)
      data[36]=.1
      return {key:new Uint8Array(buffer)[0],sampleRate:1000,getChannelData:()=>data}
    }
  }
  for(const key of ['Gain','DynamicsCompressor','Convolver','StereoPanner','BufferSource'])
    AudioClock.prototype['create'+key]=node

  const context={pianoScores:pieces,AudioContext:AudioClock,window:{requestIdleCallback(){}},
    pianoKeys:Object.fromEntries(Object.keys(bank).map(key=>[key,btoa(String.fromCharCode(+key))])),
    atob,document:{body:{classList:{toggle(){}}}},$:()=>({setAttribute(){}})}
  const factory=vm.runInNewContext(read('piano.js')+';createPiano',context)
  let score
  let groups, judgments
  const piano=factory('satie',(piece,phrases)=>{
    activeStrikes=[]
    score=piece
    groups=phrases
    judgments=new Set()
  },phrase=>{
    assert(!judgments.has(phrase))
    judgments.add(phrase)
    return play(phrase.height>0, judgments.size-1)
  })
  piano.run(true)
  await new Promise(resolve=>setImmediate(resolve))
  for(let track=0;track<3;track++){
    clock.outputLatency=latency
    const playing=score, playedGroups=groups, decisions=judgments
    // Derive the expected performance independently from the serialized
    // score. The lower staff must be identical in every performance.
    const expected=[]
    let group=-1
    const starts=score.cues.map(([,heads])=>score.notes[heads[0][0]][0])
    for(const note of score.notes){
      if(note[0]>=starts[group+1])group++
      if(note[4]===1 || group<0 || play(score.cues[group][0]>0,group))expected.push(note)
    }
    let i=0, maxError=0, speed=1
    const strikes=activeStrikes
    for(let frame=0;score===playing && frame<20000;frame++){
      clock.currentTime+=1/60
      const held=frame%158<43
      speed+=((held?2.1:1)-speed)*(1-Math.exp(-(held?4:1.65)/60))
      piano.advance(speed)
      while(score===playing && i<strikes.length && strikes[i][0]<=clock.currentTime) {
        const [,key,ratio]=strikes[i]
        const [at,pitch]=expected[i++]
        assert(Math.abs(key+12*Math.log2(ratio)-pitch)<.001)
        maxError=Math.max(maxError,Math.abs(at-piano.time)/speed)
      }
    }
    assert.notEqual(score,playing)
    assert.equal(strikes.length,expected.length)
    assert.equal(i,strikes.length)
    assert.equal(decisions.size,playedGroups.length)
    assert(maxError<35,playing.id+' peak offset '+maxError+' ms')
  }
}

test('perfect runs preserve every original key and attack through tempo changes',()=>simulate(()=>true))
test('missing a ring omits its right-hand phrase but retains all left-hand notes',()=>simulate(ring=>!ring))
test('jumping over black notes leaves the accompaniment intact',()=>simulate(ring=>ring))
test('missing every gesture plays the pickup and full left hand',()=>simulate(()=>false))
