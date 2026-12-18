// The blue dot, the line under it and the projected notes share one
// continuous coordinate system. Changing the view never resets the phase.
const surf = (() => {
  const canvas = $('#signal')
  const ctx = canvas.getContext('2d')
  const number = $('#number'), copy = $('.copy'), error = $('#error')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const landscape = matchMedia('(max-height:480px) and (orientation:landscape)')
  const tau = 2 * Math.PI
  const { sin, cos, exp, abs, min, max } = Math
  const clamp = (v, lo=0, hi=1) => max(lo, min(hi, v))
  const lerp = (a, b, k) => a + (b-a)*k
  const damp = (v, target, rate, dt) => lerp(v, target, 1-exp(-rate*dt))
  const ease = t => t*t*t*(10+t*(6*t-15))
  const gravity = 1280
  const pace = 191
  let width, height, unit, bottom, restingTop, topShift, numberShift, textShift
  let ink, blue, paper, xScale, yScale, origin, axis, radius
  let position = 0, speed = 0, clock = 0
  let playing = false, paused = false, held = false, flight = false
  let camera = 0, zoom = 0, charge = 0, pressDepth = 0, springSpeed = 0
  let y = 0, vy = 0, impact = 0, pitch = 0, pitchSpeed = 0
  let lastTime = 0, request = 0, queued = false
  const ripples = [], trail = [], notes = [], blooms = []

  let touch=matchMedia('(pointer:coarse)').matches, finger=null
  let assisted=false, blend=0, lift=0, bendHeight=0, bendWidth=1
  const title=$('.title'), track=$('#track')
  let phrases, cue=0, start=0, upcoming=null, swell=0
  const piano=createPiano(query.get('piece'),(piece,groups,offset)=>{
    start=offset ? start+offset*pace/1000 : position
    phrases=groups
    notes.length=cue=0
    upcoming=null
    track.textContent=piece.artist+' · '+piece.title
  },judge,(groups,end)=>{
    upcoming={groups,end,cue:0}
  })

  // The long wave opens over the cadence, then folds back into the
  // original harmonics. Its phase stays in the same world as the notes.
  function wave(x) {
    const a = x*.0084 + .55*sin(x*.0032)
    const carrier=51*sin(a+.65) + 15*sin(.0155*x+1.9) - 9*cos(.023*x+.34)
    return swell ? lerp(carrier,55*sin(x*.0056+.5)+10*sin(x*.011+.7),swell*.9) : carrier
  }
  const slope = x => (wave(x+.5)-wave(x-.5))
  const dip = x => pressDepth * exp(-((x-position)**2)/5900)
  function echo(x) {
    let value = 0
    for (const r of ripples) {
      const d = abs(x-r.x)-r.age*485
      if (abs(d)<180) value += r.strength * cos(d*.034)*exp(-d*d/3900)
    }
    return value
  }
  function surface(x) { return wave(x)+dip(x)+echo(x) }

  // The string deflects on contact. The compression dissipates in two
  // outgoing packets instead of moving the entire waveform vertically.
  function impulse(strength) {
    if (reduced.matches) return
    ripples.push({ x:position, age:0, amplitude:strength, strength })
    if (ripples.length>5) ripples.shift()
  }
  function launch() {
    const tangent = slope(position)
    const launchSpeed = 405 + 295*charge + clamp(-tangent*speed*.52, -55, 115)
    y = surface(position)
    // A small allowance for releasing on either side of a beat. Predict the
    // slowing glide, then solve the ballistic arc through the next ring.
    const ring=notes.find(n=>n.height && !n.cut && !n.hit && n.x>position)
    vy = -launchSpeed
    if (ring && !assisted) {
      let t=(ring.x-position)/max(pace,speed)
      for(let i=0;i<3;i++) {
        const coast=(speed-pace)*(1-exp(-1.1*t))/1.1
        t+=(ring.x-position-pace*t-coast)/(pace+(speed-pace)*exp(-1.1*t))
      }
      if(t>.15 && t<.88) {
        const target=(y-ring.y)/t+gravity*t/2
        // On an upslope a light tap otherwise falls short even at the
        // right instant. Keep full control of jumps outside this window.
        const timing=clamp(1.8-abs(t-(.39+.11*charge))*6)
        vy-=clamp(target-launchSpeed,-85,145)*timing
      }
    }
    flight = true
    trail.length = 0
    trail.push({x:position,y:y-lift,age:0})
    impulse(-pressDepth*.18)
    springSpeed = -260*charge
    charge = 0
  }
  function land() {
    const force = clamp((vy-speed*slope(position))/830,.16,1)
    flight = false
    impact = force
    springSpeed = min(430,force*455)
    impulse(8*force)
    vy = 0
    y = surface(position)
    if (queued) { queued=false; charge=.08; launch() }
  }

  function append(groups,index,base,preview) {
    while (index<groups.length) {
      const n=groups[index]
      const x=base+n.heads[0].time*pace/1000
      if(x>position+width/xScale+50)break
      for(const head of n.heads)head.x=base+head.time*pace/1000
      n.x=x
      n.preview=preview
      notes.push(n)
      index++
    }
    return index
  }
  function addNotes() {
    cue=append(phrases,cue,start,false)
    if(upcoming) {
      const base=start+upcoming.end*pace/1000
      upcoming.cue=append(upcoming.groups,upcoming.cue,base,true)
    }
    while(notes.length && notes[0].heads.at(-1).x<position-width/xScale)notes.shift()
    for(const n of notes) {
      n.cut=upcoming && !n.preview && n.heads[0].time>=upcoming.end
      if(!n.height)continue
      const level=wave(n.x)
      n.y=level-n.height+clamp((wave(n.x-80)-level)*.38,0,23)
    }
  }
  function judge(n,untilHeard=0) {
    if(assisted || n.touched)return true
    if(!flight)return !n.height
    // The hammer must be queued just before its sound leaves the speaker.
    // Project the same motion used by step() up to the note's center line.
    const t=clamp(untilHeard,0,.45)
    const g=gravity+(held ? 1670 : 0)
    const atBeat=y+vy*t+g*t*t/2
    // Accept a landing just after the beat, but never an upward pass.
    if(!n.height) {
      const falling=vy+g*t
      const grace=.115
      return falling>0 && atBeat+falling*grace+g*grace*grace/2>=surface(n.x)
    }
    return abs(screenY(n.y)-screenY(atBeat))<=radius*2.25
  }
  // In free play, a passing ring lifts the rider on a smooth crest.
  // The stave also follows the actual flight, independently of physics.
  // All five lines and the noteheads use the same displacement.
  function guide(dt) {
    const target=Number(assisted && playing)
    blend=reduced.matches ? target : clamp(blend+(target ? dt : -dt)/.32)
    lift=bendHeight=0
    if(!blend)return
    const air=y-surface(position)
    const amount=ease(blend)
    for(const n of notes) {
      const d=n.x-position
      if(n.height && !n.cut && abs(d)<230)
        lift+=n.height*.53*exp(-d*d/8600)
    }
    lift*=amount*clamp(1+air/175)
    bendHeight=amount*air-lift
    bendWidth=110+abs(bendHeight)*.37
  }
  function guided(x,v) {
    if(!bendHeight)return v
    const d=(x-position)/bendWidth
    return v+bendHeight*exp(-d*d)
  }
  function updateNotes(dt) {
    addNotes()
    for (const n of notes) {
      const dx=n.x-position
      if(dx>40 || n.heads.at(-1).passed)continue
      if(flight && n.height && Math.hypot(dx*xScale,screenY(n.y)-screenY(y))<=radius*1.95)n.touched=true
      for (const head of n.heads) {
        if(head.passed || head.x>position)continue
        head.passed=true
        // Keep the same contact rules when Web Audio is unavailable.
        n.played ??= judge(n)
        if(!n.played)continue
        n.hit=true
        const ring=n.height && head===n.heads[0]
        if(!reduced.matches) {
          blooms.push({x:head.x,y:assisted ? y-lift : ring ? n.y : surface(head.x),age:0,small:!ring})
          if(!ring)impulse(2.3)
        }
      }
    }
    for (const b of blooms) b.age+=dt
    while (blooms.length && blooms[0].age>.66) blooms.shift()
  }
  function step(dt, distance) {
    clock += dt
    camera = reduced.matches ? Number(playing) : clamp(camera+(playing ? dt/.76 : -dt/.62))
    zoom = ease(camera)
    const tangent = slope(position)
    position += distance
    if (held && !flight) charge = damp(charge,1,2.65,dt)
    const compression = held && !flight ? 13+charge*33 : 0
    springSpeed += (525*(compression-pressDepth)-35*springSpeed)*dt
    pressDepth += springSpeed*dt
    impact *= exp(-8.5*dt)
    for (const r of ripples) {
      r.age+=dt
      r.strength = r.amplitude * exp(-2.9*r.age)
    }
    while (ripples.length && ripples[0].age>1.36) ripples.shift()
    if (flight) {
      // Pressing in flight pulls the dot down. Keep holding on impact
      // to load the next jump without a release/re-press timing window.
      const gravityNow = gravity + (held ? 1670 : 0)
      y += vy*dt + gravityNow*dt*dt/2
      vy += gravityNow*dt
      if (y>=surface(position) && vy>speed*tangent) land()
    } else y = surface(position)
    guide(dt)
    for (const p of trail) p.age+=dt
    if (flight && (!trail.length || position-trail.at(-1).x>=2)) {
      trail.push({x:position,y:y-lift,age:0})
    }
    while (trail.length && trail[0].age>.54) trail.shift()
    const angle = flight ? Math.atan2(vy,max(speed,190)) : Math.atan(tangent)
    pitchSpeed += ((angle-pitch)*470-pitchSpeed*36)*dt
    pitch += pitchSpeed*dt
    updateNotes(dt)
  }

  // The numeric mark shrinks separately. Recovery actions remain at full
  // size, in document order, available by Tab even while riding.
  function measure() {
    const box=canvas.getBoundingClientRect()
    width=box.width
    height=box.height
    if (!width || !height) return
    const ratio=min(devicePixelRatio||1,2.5,Math.sqrt(4400000/(width*height)))
    canvas.width=Math.round(width*ratio)
    canvas.height=Math.round(height*ratio)
    ctx.setTransform(canvas.width/width,0,0,canvas.height/height,0,0)
    const pad = parseFloat(getComputedStyle(error).paddingTop)
    restingTop=error.offsetTop+error.offsetHeight
    bottom=$('.hud').getBoundingClientRect().top-box.top
    numberShift=landscape.matches ? 0 : max(0,pad-5)
    textShift=landscape.matches ? 0 : numberShift+number.clientHeight*.57+min(11,number.clientHeight*.1)
    topShift=textShift
    unit=clamp(min(width/690,(bottom-restingTop)/245),.61,1.08)
    paint()
  }
  function compose() {
    number.style.transform='translateY('+(-numberShift*zoom)+'px) scale('+(landscape.matches?1:1-.57*zoom)+')'
    copy.style.transform='translateY('+(-textShift*zoom)+'px)'
    const available = bottom-restingTop+topShift*zoom
    xScale = unit*(1+zoom*.22)
    yScale = min(available/(288+zoom*86),unit*(.94+.67*zoom))
    origin=width*lerp(.218,.296,zoom)
    axis=bottom-available*lerp(.405,.352,zoom)
    radius=unit*(12.6+zoom*3.9)
  }
  const screenX = x => origin+(x-position)*xScale
  function screenY(v) {
    // Soft camera limit for high jumps, without clipping the controls.
    const high = min(v+116,0)
    const low = max(v-49,0)
    return axis+(v-high-low+high/(1-high/164)+low/(1+low/56))*yScale
  }
  const begin = () => ctx.beginPath()
  function stroke(color,size,alpha=1) {
    ctx.strokeStyle=color
    ctx.lineWidth=size
    ctx.globalAlpha=alpha
    ctx.lineCap=ctx.lineJoin='round'
    ctx.stroke()
    ctx.globalAlpha=1
  }
  function dot(x,y,r,color,alpha=1) {
    begin()
    ctx.arc(x,y,r,0,tau)
    ctx.globalAlpha=alpha
    ctx.fillStyle=color
    ctx.fill()
    ctx.globalAlpha=1
  }
  function ring(x,y,r,color,size,alpha=1) {
    begin()
    ctx.arc(x,y,r,0,tau)
    stroke(color,size,alpha)
  }

  // A ruled surface between two harmonics. Shared samples keep the dot,
  // the solid carrier and the faint strands phase-locked while zooming.
  let center,spread,bend
  function strands() {
    const count = Math.ceil(width/3)+2
    if (center?.length!==count) {
      center=new Float32Array(count)
      spread=new Float32Array(count)
      bend=new Float32Array(count)
    }
    const phase = reduced.matches ? 0 : clock*.54
    for (let i=0;i<count;i++) {
      const x=position+(i*3-origin)/xScale
      const carrier=guided(x,surface(x))
      center[i]=screenY(carrier)
      const second=53*sin(x*.0089+phase*.48+1.45)+24*cos(x*.018+phase*.77)+15*sin(x*.005-phase)
      spread[i]=(second-carrier)*yScale+(screenY(carrier)-axis-carrier*yScale)*blend
      bend[i]=yScale*(1-.32*swell)*(42*sin(x*.011-phase*.62)+17*cos(x*.016+phase*.31))
    }
    const lines=24
    for (let j=1;j<=lines;j++) {
      const t=j/lines
      const curve=sin(t*Math.PI)
      begin()
      for(let i=0;i<count;i++)ctx.lineTo(i*3,center[i]+t*spread[i]+curve*bend[i])
      stroke(blue,.8+.15*zoom,.075+.066*(1-t))
    }
    for(const line of [-2,-1,1,2]) {
      begin()
      for(let i=0;i<count;i++)ctx.lineTo(i*3,center[i]+line*staffGap())
      stroke(blue,1+.2*zoom,.31)
    }
    begin()
    for(let i=0;i<count;i++)ctx.lineTo(i*3,center[i])
    stroke(blue,1.65+.28*zoom,.46)
    const fade=ctx.createLinearGradient(max(0,origin-350*xScale),0,origin,0)
    fade.addColorStop(0,'#2563eb00')
    fade.addColorStop(1,blue)
    begin()
    for(let i=0;i*3<=origin;i++)ctx.lineTo(i*3,center[i])
    ctx.lineTo(origin,screenY(guided(position,surface(position))))
    stroke(fade,2.65+charge*1.45)
  }
  const staffGap = () => unit*(9+zoom*2.3)
  function drawNotes() {
    const gap=staffGap()
    for (const n of notes) {
      const x=screenX(n.x)
      if (screenX(n.heads.at(-1).x)<-46 || x>width+46)continue
      const joined=n.heads.length>1
      const missed=n.heads[0].passed && !n.played
      const down=n.heads[0].step>=1 ? -1 : 1
      const arrival=piano.arrival
      const mix=n.preview ? ease(clamp(arrival*1.55)) :
        n.cut ? 1-ease(clamp(arrival*4)) : 1-ease(clamp((arrival-.68)/.32))
      const alpha=mix*clamp(1+(screenX(n.heads.at(-1).x)-origin)/(230*xScale),.12,1)
      for(const h of n.heads) {
        h.sx=screenX(h.x)
        const align=blend*ease(clamp(1-abs(h.x-position)/92))
        h.sy=screenY(guided(h.x,surface(h.x)))-h.step*gap*.5*(1-align)
      }
      const first=n.heads[0], last=n.heads.at(-1)
      // A blue cue has only one target, the ring. The matching notes
      // below it show which phrase the jump will play.
      const approach=blend*ease(clamp(1-abs(n.x-position)/155))
      const ringY=n.height ? lerp(screenY(n.y),first.sy,approach) : 0
      if(n.height && !first.passed) {
        const top=ringY+radius*1.35
        const bottom=first.sy-(down>0 ? 4.3 : 1.1)*gap
        for(let yy=top;yy<bottom;yy+=gap*.73)dot(x,yy,gap*.1,blue,.36*alpha)
      }
      // Keep stems vertical and the beam straight, even on a steep wave.
      const slope=joined ? clamp((last.sy-first.sy)/(last.sx-first.sx),-.42,.42) : 0
      let beam=down*first.sy-3.55*gap
      for(const h of n.heads)
        beam=min(beam,down*(h.sy-(h.sx-x)*slope)-2.65*gap)
      for(const h of n.heads) {
        const sounding=n.played && h.passed
        const color=sounding || n.height ? blue : ink
        const end=down*beam+slope*(h.sx-x)
        ctx.save()
        ctx.translate(h.sx,h.sy)
        ctx.scale(gap*down,gap*down)
        ctx.globalAlpha=alpha*(missed ? .19 : n.height && !sounding ? .49 : 1)
        ctx.fillStyle=ctx.strokeStyle=color
        ctx.lineWidth=.23
        begin()
        ctx.moveTo(.65,-.15)
        ctx.lineTo(.65,(end-h.sy)*down/gap)
        ctx.stroke()
        if(!joined && h.value===8) {
          begin()
          ctx.moveTo(.55,-3.59)
          ctx.bezierCurveTo(1.04,-2.95,2.28,-2.45,1.35,-1.1)
          ctx.bezierCurveTo(1.61,-2.12,1.25,-2.31,.55,-2.72)
          ctx.fill()
        }
        ctx.rotate(-.39)
        begin()
        ctx.ellipse(0,0,.81,.555,0,0,tau)
        if(h.value===2 || missed)ctx.ellipse(0,0,.54,.255,.58,0,tau)
        ctx.fill('evenodd')
        ctx.restore()
      }
      if(joined) {
        const offset=.65*gap*down
        begin()
        ctx.moveTo(x+offset,down*beam)
        ctx.lineTo(last.sx+offset,down*beam+slope*(last.sx-x))
        stroke(n.height || (n.played && last.passed) ? blue : ink,.44*gap,
          alpha*(missed ? .19 : n.height && !last.passed ? .49 : 1))
      }
      if(n.height && !n.hit) {
        const r=radius*.82, cy=ringY
        const opacity=missed ? .19*alpha : alpha
        dot(x,cy,r,paper,opacity)
        ring(x,cy,r,blue,radius*.275,opacity)
        if(!missed)dot(x,cy,r*.26,blue,opacity)
      }
    }
    for(const b of blooms){
      const t=b.age/.66
      if (t>1)continue
      const x=screenX(b.x),cy=screenY(b.y)
      if(b.small) {
        ring(x,cy,radius*(1+1.6*t),blue,1.6,.65*(1-t)**3)
        continue
      }
      ring(x,cy,radius*(1+3.7*(1-(1-t)**2)),blue,1.9,(1-t)**2)
      ring(x,cy,radius*(.5+2*t),blue,1.2,(1-t)**2)
    }
  }
  function rider() {
    const cy=screenY(y-lift)
    // A time-based, tapered trajectory. On landing it stays in world
    // space and fades in place, independent of the display refresh rate.
    if(trail.length>1 && !reduced.matches) {
      const path=[...trail]
      if(flight)path.push({x:position,y:y-lift,age:0})
      begin()
      for(const sign of [1,-1]) {
        for(let j=0;j<path.length;j++) {
          const p=path[sign===1?j:path.length-j-1]
          const thickness=radius*.41*(1-p.age/.54)**2
          ctx.lineTo(screenX(p.x),screenY(p.y)+sign*thickness)
        }
      }
      ctx.fillStyle=blue
      ctx.globalAlpha=.36
      ctx.fill()
      ctx.globalAlpha=1
    }
    const squash=clamp((pressDepth/46)*.2+impact*.24,-.05,.32)
    const stretch=flight ? min(.17,abs(vy)/4500) : 0
    ctx.save()
    ctx.translate(origin,cy)
    ctx.rotate(pitch)
    const aspect=1+squash+stretch
    ctx.scale(aspect,1/aspect)
    dot(0,0,radius*(1.44+.28*charge),blue,.11+.05*charge)
    dot(0,0,radius,blue)
    if(charge>.001) dot(0,0,radius*.56*charge,paper)
    ctx.restore()
  }
  function paint() {
    if (!width) return
    const colors=getComputedStyle(document.documentElement)
    ink=colors.getPropertyValue('--ink').trim()
    blue=colors.getPropertyValue('--signal').trim()
    paper=colors.getPropertyValue('--paper').trim()
    compose()
    addNotes()
    ctx.clearRect(0,0,width,height)
    strands()
    drawNotes()
    rider()
  }

  function schedule() {
    if(!request && !document.hidden && !paused &&
        (playing || camera>0 || !reduced.matches)) request=requestAnimationFrame(frame)
  }
  function frame(now) {
    request=0
    if(paused || document.hidden) return
    const dt=lastTime ? clamp((now-lastTime)/1000,0,.066) : 0
    if(lastTime && !playing && !camera && dt<.032){schedule();return}
    lastTime=now
    const target=playing ? pace+(held ? 134+charge*95 : 0) : 0
    speed=damp(speed,target,flight ? 1.1 : held ? 5.3 : playing ? 2.35 : 6.2,dt)
    if(playing) {
      piano.advance(speed/pace,dt)
      swell=reduced.matches ? 0 : piano.swell
      title.style.opacity=1-ease(clamp((piano.swell-.6)/.36))
    }
    // Anchor the world to the transport, even after a delayed frame.
    const distance=playing ? start+pace*piano.time/1000-position : 0
    const steps=max(1,Math.ceil(dt*120))
    for(let i=0;i<steps;i++)step(dt/steps,distance/steps)
    paint()
    schedule()
  }
  function clearPress() {
    finger=null
    held=false
    queued=false
    charge=0
    document.body.classList.remove('pressed')
  }
  function pause(value) {
    if(!playing)return
    paused=value
    document.body.classList.toggle('paused',paused)
    clearPress()
    piano.run(!paused)
    lastTime=0
    if(paused){cancelAnimationFrame(request);request=0}
    else schedule()
  }
  function collapse() {
    clearPress()
    playing=paused=false
    document.body.classList.remove('riding','paused')
    piano.exit()
    swell=0
    title.style.opacity=1
    if(reduced.matches) {
      camera=zoom=speed=pressDepth=springSpeed=impact=blend=lift=bendHeight=0
      flight=false
      y=wave(position)
      paint()
    }
    lastTime=0
    schedule()
  }
  function press() {
    if(paused){pause(false);return}
    if(!playing){
      playing=true
      piano.run(true)
      document.body.classList.add('riding')
      lastTime=0
      speed=max(speed,172)
    }
    held=true
    document.body.classList.add('pressed')
    if(!flight) springSpeed=max(100,springSpeed)
    schedule()
  }
  function release() {
    piano.unlock()
    if(!held)return
    held=false
    document.body.classList.remove('pressed')
    if(!flight) launch()
    else if(vy>0 && surface(position)-y<vy*.106) queued=true
  }

  // The command field exists only while open. A command never gets
  // evaluated as code or forwarded to an app/server.
  const command=$('#command'), input=$('#commandInput')
  const cursor=$('#cursor')
  function moveCursor() {
    if(command.hidden)return
    command.style.setProperty('--cols',max(8,min(20,input.value.length+2))+'ch')
    cursor.hidden=input.selectionStart!==input.selectionEnd
    cursor.style.left='calc('+input.selectionStart+'ch - '+input.scrollLeft+'px)'
  }
  input.addEventListener('scroll',moveCursor)
  input.addEventListener('select',moveCursor)
  document.addEventListener('selectionchange',moveCursor)
  const reply=$('#reply')
  let resumeAfterCommand=false, replyTimer
  function showReply(message,ms) {
    reply.textContent=message
    title.hidden=true
    reply.hidden=false
    replyTimer=setTimeout(()=>{
      reply.hidden=true
      title.hidden=false
    },ms)
  }
  function openCommand() {
    resumeAfterCommand=playing && !paused
    if(resumeAfterCommand)pause(true)
    command.hidden=false
    clearTimeout(replyTimer)
    reply.hidden=true
    title.hidden=true
    input.value='/'
    input.removeAttribute('aria-invalid')
    input.focus({preventScroll:true})
    input.setSelectionRange(1,1)
    moveCursor()
  }
  function closeCommand(restore) {
    if(command.hidden)return
    command.hidden=true
    title.hidden=false
    input.blur()
    if(restore && resumeAfterCommand && !document.hidden && document.hasFocus())pause(false)
    resumeAfterCommand=false
    paint()
  }
  command.addEventListener('submit',event=>{
    event.preventDefault()
    const value=input.value.trim().toLowerCase()
    if(value==='/contr') {
      closeCommand(true)
      showReply('贡献者 · rainhuang',5000)
    } else if(value==='/cheat') {
      assisted=!assisted
      closeCommand(true)
      showReply(assisted ? '已开启随波模式' : '已返回合奏模式',1800)
    } else {
      input.setAttribute('aria-invalid','true')
      $('#notice').textContent='未知命令'
      input.select()
    }
  })
  input.addEventListener('input',()=>{
    input.removeAttribute('aria-invalid')
    moveCursor()
  })
  input.addEventListener('blur',()=>closeCommand(false))

  function useTouch(value) {
    touch=value
    document.body.classList.toggle('touch',value)
  }
  useTouch(touch)
  // A single captured finger owns the gesture. Releasing outside the wave
  // is safe, and a system interruption never triggers a phantom jump.
  const main=$('main')
  const inLane=target=>target.closest('#touchArea,.space')
  // Open on release so focus and the software keyboard share the gesture.
  let titlePress
  title.addEventListener('pointerdown',e=>{
    if(!e.isPrimary || e.pointerType==='mouse')return
    e.preventDefault()
    titlePress={id:e.pointerId,at:e.timeStamp,x:e.clientX,y:e.clientY}
  })
  title.addEventListener('pointercancel',()=>{titlePress=null})
  title.addEventListener('contextmenu',e=>e.preventDefault())
  title.addEventListener('pointerup',e=>{
    if(e.pointerId!==titlePress?.id)return
    const {at,x,y}=titlePress
    titlePress=null
    if(e.timeStamp-at>=500 && Math.hypot(e.clientX-x,e.clientY-y)<16) {
      e.preventDefault()
      openCommand()
    }
  })
  main.addEventListener('pointerdown',e=>{
    if(!['touch','pen'].includes(e.pointerType) || !e.isPrimary || !inLane(e.target))return
    e.preventDefault()
    if(!command.hidden){closeCommand(true);return}
    if(finger!==null || held)return
    if(!touch)useTouch(true)
    if(document.activeElement!==document.body)document.activeElement.blur()
    finger=e.pointerId
    main.setPointerCapture(finger)
    press()
  })
  main.addEventListener('pointerup',e=>{
    if(e.pointerId!==finger)return
    finger=null
    release()
  })
  for(const type of ['pointercancel','lostpointercapture'])
    main.addEventListener(type,e=>{if(e.pointerId===finger)clearPress()})
  main.addEventListener('contextmenu',e=>{if(touch && inLane(e.target))e.preventDefault()})
  $('#touchKeys').addEventListener('click',e=>{
    const button=e.target.closest('button')
    if(!button)return
    if(e.detail)button.blur()
    switch(button.id){
      case 'touchPause': pause(!paused);break
      case 'touchExit': collapse();break
    }
  })

  // Space is reserved for the wave only when the page itself has focus.
  // Links, selects and buttons keep their native keyboard semantics.
  document.addEventListener('keydown',e=>{
    if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing)return
    if(!command.hidden){
      if(e.key==='Escape'){e.preventDefault();closeCommand(true)}
      return
    }
    if(e.key==='Escape' && playing && !e.target.matches('select')){
      e.preventDefault()
      collapse()
      return
    }
    if(e.key==='Tab'){clearPress();return}
    if(e.target!==document.body && e.target!==document.documentElement)return
    if(e.key==='/' || (e.code==='Slash' && !e.shiftKey)){
      e.preventDefault()
      if(!e.repeat)openCommand()
      return
    }
    if(!['Space','KeyP','KeyN'].includes(e.code))return
    e.preventDefault()
    if(e.repeat)return
    if(e.code==='Space'){
      if(finger!==null)return
      if(touch)useTouch(false)
      press()
    }
    else if(e.code==='KeyN'){
      if(playing){piano.next();paint()}
    }
    else pause(!paused)
  })
  document.addEventListener('keyup',e=>{
    if(e.code==='Space' && held && finger===null){e.preventDefault();release()}
  })
  document.addEventListener('focusin',clearPress)
  $('#theme').addEventListener('pointerdown',e=>{
    if(e.button===0)e.preventDefault()
  })
  $('#theme').addEventListener('click',e=>{
    if(e.detail && document.activeElement!==document.body)document.activeElement.blur()
  })
  window.addEventListener('blur',()=>{closeCommand(false);pause(true)})
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){pause(true);cancelAnimationFrame(request);request=0}
    lastTime=0
    schedule()
  })
  reduced.addEventListener('change',()=>{lastTime=0;paint();schedule()})
  const observer=new ResizeObserver(measure)
  for(const node of [canvas,copy,number,$('.hud')])observer.observe(node)
  y=wave(0)
  measure()
  schedule()
  return {paint}
})()
