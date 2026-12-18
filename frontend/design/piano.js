// The transport measures time in score milliseconds. Only the onset spacing
// and damper follow the rider's speed. Each hammer always plays at its pitch.
function createPiano(firstId, onChange, judge, onDeck=()=>{}) {
  // The last and first 3.5 seconds share one seven-second envelope.
  const half=3500
  const smooth=v=>v<=0 ? 0 : v>=1 ? 1 : v*v*(3-2*v)
  let bag=[], piece, pending=null, end, manual=false, incoming=false
  let audio=null, master, ready=false, unavailable=false
  let active=false, previous=null, time=0, rendered=0, index=0
  const timeline=[]
  const keys = new Map(), voices = new Set()
  let phrases, phraseIndex

  function reflectAudio() {
    document.body.classList.toggle('audible',active && !unavailable)
  }
  async function loadKeys() {
    if(audio || unavailable)return
    let session=null
    try {
      session=audio=new AudioContext({latencyHint:'interactive'})
      if(!active)audio.suspend().catch(()=>{})
      master=audio.createGain()
      master.gain.value=.94
      const limiter=audio.createDynamicsCompressor()
      limiter.threshold.value=-12
      limiter.knee.value=12
      limiter.ratio.value=4
      limiter.attack.value=.003
      limiter.release.value=.18
      master.connect(limiter).connect(audio.destination)
      // A quiet, diffuse stereo tail around the close-miked mono samples.
      const room=audio.createConvolver()
      const reflections=audio.createBuffer(2,Math.floor(audio.sampleRate*1.25),audio.sampleRate)
      for(let channel=0;channel<2;channel++) {
        const data=reflections.getChannelData(channel)
        for(let i=Math.floor(.019*audio.sampleRate);i<data.length;i++)
          data[i]=(Math.random()*2-1)*(1-i/data.length)**4
      }
      room.buffer=reflections
      const wet=audio.createGain()
      wet.gain.value=.24
      master.connect(room).connect(wet).connect(limiter)
      if(ready)return
      const decoded=await Promise.all(Object.entries(pianoKeys).map(async ([key,data])=>{
        const buffer=Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : decode(data)
        const pcm=await session.decodeAudioData(buffer.buffer)
        // MP3 padding varies by decoder and sample. Start 2ms before the
        // hammer, preserving its attack, including on pitch-shifted keys.
        const first=pcm.getChannelData(0).findIndex(v=>Math.abs(v)>.004)
        return [Number(key),{pcm,offset:Math.max(0,first/pcm.sampleRate-.002)}]
      }))
      if(session!==audio)return
      for(const [key,value] of decoded)keys.set(key,value)
      ready=true
    } catch {
      if(session!==audio)return
      unavailable=true
      reflectAudio()
    }
  }
  function decode(encoded) {
    const binary=atob(encoded)
    const bytes=new Uint8Array(binary.length)
    for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i)
    return bytes
  }
  // Cold audio-device startup can block the first input for several frames.
  // Prepare a suspended context after first paint. Only a key resumes it.
  if(window.requestIdleCallback)window.requestIdleCallback(loadKeys)
  else setTimeout(loadKeys,120)
  function unlock() {
    // Some touch browsers grant activation on release instead of press.
    if(!active || !audio || audio.state==='running')return
    const session=audio
    session.resume().catch(()=>{
      if(audio!==session || !active)return
      unavailable=true
      reflectAudio()
    })
  }
  function run(value) {
    active=value
    previous=null
    if(active) {
      loadKeys()
      unlock()
    } else if(audio)audio.suspend().catch(()=>{})
    reflectAudio()
  }
  function exit() {
    // Esc ends a performance. Only an actual pause reuses a suspended
    // device. Keep decoded samples and the selected piece.
    active=false
    const old=audio
    audio=master=null
    unavailable=false
    voices.clear()
    if(old)old.close().catch(()=>{})
    reflectAudio()
    rewind()
  }
  function fade(voice, when, decay) {
    voice.gain.setTargetAtTime(.00001,when,decay)
    voice.source.stop(when+decay*7)
    voices.delete(voice)
  }
  function pick(id) {
    if (!bag.length) {
      bag=[...pianoScores]
      for(let i=bag.length-1;i>0;i--) {
        const j=Math.floor(Math.random()*(i+1))
        ;[bag[i],bag[j]]=[bag[j],bag[i]]
      }
      if(bag[0]===piece)bag.push(bag.shift())
    }
    const chosen=bag.findIndex(item=>item.id===id)
    return bag.splice(Math.max(0,chosen),1)[0]
  }
  function groupsFor(track) {
    return track.cues.map(([height,heads])=>({
      height,heads:heads.map(([event,step,value])=>({
        event,step,value,time:track.notes[event][0]
      }))
    }))
  }
  function rewind() {
    if(pending)bag.unshift(pending.track)
    pending=null
    incoming=false
    timeline.length=0
    time=rendered=-90
    previous=null
    begin(groupsFor(piece),0)
  }
  function begin(groups,offset) {
    end=piece.duration-550
    manual=false
    index=0
    phraseIndex=-1
    phrases=groups
    onChange(piece,groups,offset)
  }
  function prepare() {
    if(pending)return
    const track=pick()
    pending={track,groups:groupsFor(track)}
    onDeck(pending.groups,end)
  }
  function next() {
    if(!active || pending || (incoming && time<half))return
    manual=true
    end=rendered+half
    for(const voice of voices)voice.end=Math.min(voice.end,end-420)
    prepare()
  }
  function join() {
    // Retain the interface's latency history, the audio graph, and every
    // existing piano tail. Rebase their coordinates at the same instant.
    const offset=end
    for(const voice of voices)voice.end-=offset
    for(const frame of timeline)frame.score-=offset
    rendered-=offset
    time-=offset
    incoming=true
    piece=pending.track
    const groups=pending.groups
    pending=null
    begin(groups,offset)
  }
  function strike(event, when, untilHeard) {
    const [at,key,length,velocity,left]=piece.notes[event]
    while(phraseIndex+1<phrases.length && phrases[phraseIndex+1].heads[0].time<=at)
      phraseIndex++
    const phrase=phrases[phraseIndex]
    let gain=left ? .96 : .86, duration=length, decay=key<54 ? .135 : .093
    // Left-hand voices play independently, even when both hands strike
    // together. Only a right-hand attack can consume a gesture.
    if(phrase && !left) {
      phrase.played ??= judge(phrase,untilHeard)
      if(!phrase.played)return
      const head=phrase.heads.findIndex(h=>h.event===event)
      if(head>=0 && phrase.height) {
        gain=head===0 ? 1.50 : 1.23
        duration+=Math.min(190,length*.17)
        decay=.175
      } else if(head>=0)gain=head===0 ? 1.25 : 1.05
    }
    if(incoming)gain*=.52+.48*smooth(at/half)
    const closing=smooth(1-(end-at)/half)
    gain*=1-closing*(manual ? 1 : .58)
    // Ease up on the damper through the cadence instead of cutting off
    // sustaining strings when the new score is loaded.
    if(manual)duration=Math.min(duration,Math.max(80,end-at-420))
    else if(end-at<1850) {
      duration=Math.max(duration,end-at+120)
      decay=.31
    }
    const sample=Math.round(key/3)*3
    const source=audio.createBufferSource()
    const {pcm,offset}=keys.get(sample)
    source.buffer=pcm
    source.playbackRate.value=2**((key-sample)/12)
    const env=audio.createGain()
    env.gain.value=gain*.46*(velocity/80)**1.7
    const pan=audio.createStereoPanner()
    pan.pan.value=(key-60)*.009
    source.connect(env).connect(pan).connect(master)
    const voice={source,gain:env.gain,end:at+duration,decay}
    voices.add(voice)
    source.onended=()=>voices.delete(voice)
    source.start(when,offset)
  }
  const lookahead=.033
  function schedule(rate, latency) {
    const now=audio.currentTime
    // Schedule against the audio render clock only. Device delay belongs
    // to the display, otherwise a change in latency can collapse a chord.
    const lead=.008 // compressor lookahead and piano attack
    const until=at=>(at-rendered)/(rate*1000)
    while(index<piece.notes.length) {
      const remaining=until(piece.notes[index][0])
      if(piece.notes[index][0]>=end || remaining>lookahead)break
      if(remaining>-.09)strike(index,now+Math.max(0,remaining-lead),remaining+latency)
      index++
    }
    for(const voice of voices) {
      const release=until(voice.end)-lead
      if(release<=.018)fade(voice,now+Math.max(0,release),voice.decay)
    }
  }
  function advance(rate, physicsDelta=0) {
    if(!active || (!ready && !unavailable))return
    const now=unavailable ? performance.now() : audio.currentTime*1000
    // Ease toward normal tempo around the seam even under a held key.
    const edge=Math.min(end-rendered,incoming ? rendered : Infinity)
    rate=1+(rate-1)*smooth((edge-half)/1050)
    const delta=previous===null ? 0 : Math.max(0,now-previous)*rate
    previous=now
    rendered+=delta
    const latency=unavailable ? 0 : (audio.outputLatency||0)+(audio.baseLatency||0)
    // A Bluetooth output can hold several changes of speed in its queue.
    // Interpolate the actual tempo history at the frame reaching the ear.
    if(timeline.at(-1)?.stamp!==now)timeline.push({stamp:now,score:rendered})
    const heard=now-latency*1000
    while(timeline.length>1 && timeline[1].stamp<=heard)timeline.shift()
    const [a,b]=timeline
    const fraction=b ? Math.max(0,(heard-a.stamp)/(b.stamp-a.stamp)) : 0
    time=Math.max(time,b ? a.score+(b.score-a.score)*fraction : a.score)
    if(rendered>=end-half)prepare()
    // Queue the first attack with the same lookahead as every other note.
    // On a manual cut there can still be a final attack on the old score.
    if(rendered>=end-(unavailable ? 0 : lookahead*1000)) {
      if(!unavailable)schedule(rate,latency+physicsDelta)
      join()
    }
    if(!unavailable)schedule(rate,latency+physicsDelta)
  }
  piece=pick(firstId)
  rewind()
  return {
    run,exit,unlock,advance,next,
    get time(){return incoming ? time : Math.max(0,time)},
    get swell(){
      const closing=smooth(1-(end-time)/half)
      const opening=incoming ? 1-smooth(time/half) : 0
      return Math.max(closing,opening)
    },
    get arrival(){return pending ? smooth(1-(end-time)/half) : 0}
  }
}
