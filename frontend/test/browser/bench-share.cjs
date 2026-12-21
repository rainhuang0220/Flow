// Two independent SFUClient instances on one page for a shared monotonic
// clock. Real Chrome RTP encoding/decoding via the local Go SFU. The desktop
// picker uses a local animated tab in FLOW_SHARE_TAB mode, a canvas stream
// otherwise. A generated tone replaces the physical mic.
const { execFileSync,spawn }=require('node:child_process')
const { createHmac,randomBytes }=require('node:crypto')
const { createInterface }=require('node:readline')
const { once }=require('node:events')
const fs=require('node:fs'), path=require('node:path'), os=require('node:os')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const assert=require('node:assert/strict')

function ticket(room,pid) {
  const data={exp:Math.floor(Date.now()/1000)+120,jti:randomBytes(16).toString('hex'),name:'local'+pid,pid,room,uid:pid}
  const body='v1.'+Buffer.from(JSON.stringify(data)).toString('base64url')
  return body+'.'+createHmac('sha256','capacity-admission-secret-do-not-use').update(body).digest('base64url')
}
// FLOW_SHARE_TAB exercises the browser picker path with a dedicated local
// Chrome tab. Start at the UI default, then switch without restarting capture.
const realTab=process.env.FLOW_SHARE_TAB==='1'
const cycles=realTab && process.env.FLOW_SHARE_CYCLES==='1'
// Optional latency experiment. Keep pixel readback off the frame-rate path.
const instantSwitch=process.env.FLOW_SHARE_LATENCY==='immediate'
const timing=realTab && !cycles && (instantSwitch || process.env.FLOW_SHARE_LATENCY==='1')
const tabHeight=process.env.FLOW_TAB_HEIGHT==='1600'?1600:1440
const tabName='FlowBenchSource-'+randomBytes(10).toString('hex')
async function shareSource(browser) {
  const source=await browser.newPage()
  const cdp=await source.createCDPSession()
  const {windowId}=await cdp.send('Browser.getWindowForTarget')
  const bounds=await source.evaluate(h=>({width:2560+outerWidth-innerWidth,height:h+outerHeight-innerHeight}),tabHeight)
  await cdp.send('Browser.setWindowBounds',{windowId,bounds})
  await source.waitForFunction(h=>innerWidth===2560 && innerHeight===h,{timeout:4000},tabHeight)
  await source.setContent('<title>'+tabName+'</title><style>body{margin:0;overflow:hidden}</style><canvas width="2560" height="'+tabHeight+'"></canvas>')
  await source.evaluate(timing=>{
    const g=document.querySelector('canvas').getContext('2d')
    g.fillStyle='white';g.fillRect(0,0,2560,innerHeight)
    g.fillStyle='black';g.font='16px monospace'
    for(let i=0;i<30;i++)g.fillText('Flow 2026   |   48.09 ms    48.90 ms    80.94 ms    XyZ '+i,40,50+25*i)
    function animate(t){
      if(timing) {
        // Two rows of complementary bits. Both tabs use the same browser
        // clock through timeOrigin, independent of their navigation times.
        const stamp=Math.floor(performance.timeOrigin+performance.now()) % 65536
        const word=stamp | (((stamp>>8) ^ (stamp&255) ^ 0xa5)<<16)
        for(let i=0;i<24;i++){
          const set=word & (1<<i)
          g.fillStyle=set?'white':'black';g.fillRect(768+32*i,32,32,32)
          g.fillStyle=set?'black':'white';g.fillRect(768+32*i,64,32,32)
        }
      }
      g.fillStyle='white';g.fillRect(0,800,2560,640)
      for(let i=0;i<16;i++){
        g.fillStyle=i%2?'#1864ed':'#14a790'
        g.fillRect(24+i*157,821,100,100+Math.sin(i+t/300)*90+265)
      }
      requestAnimationFrame(animate)
    }
    requestAnimationFrame(animate)
  },timing)
}
async function run(){
  const {createServer}=await import('vite')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'flow-share-'))
  const bin=path.join(dir,'capacity')
  const cwd=path.resolve(__dirname,'../../../sfu')
  const build=['build','-o',bin]
  // Compile the old router in isolation without switching or modifying the checkout.
  if(process.env.FLOW_ROUTER_BASELINE==='1') {
    const old=path.join(dir,'old.go'),overlay=path.join(dir,'overlay.json')
    fs.writeFileSync(old,execFileSync('git',['show','ef32bfd:sfu/internal/router/router.go'],{cwd}))
    fs.writeFileSync(overlay,JSON.stringify({Replace:{[path.join(cwd,'internal/router/router.go')]:old}}))
    build.push('-overlay',overlay)
  }
  execFileSync('go',[...build,'./cmd/capacity'],{cwd})
  const child=spawn(bin,['-server'],{stdio:['pipe','pipe','inherit']})
  const closed=once(child,'close')
  let browser,vite
  try{
    const lines=createInterface({input:child.stdout})
    if(process.env.DEBUG_MEDIA) lines.on('line',line=>{if(!line.startsWith('url=')) console.log(line)})
    const [line]=await Promise.race([once(lines,'line'),closed.then(()=>{throw Error('local SFU unavailable')})])
    assert(line.startsWith('url=http://127.0.0.1:'))
    const sfuUrl=line.replace('url=http','ws')+'/ws'
    vite=await createServer({server:{host:'127.0.0.1',port:0}})
    await vite.listen()
    browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ...(realTab ? {defaultViewport:null} : {}),
      args:['--autoplay-policy=no-user-gesture-required',...(realTab ? [
        '--auto-select-tab-capture-source-by-title='+tabName,'--screen-info={3840x2160}',
        '--window-size=2560,1527','--force-device-scale-factor=1'
      ]:[])]})
    console.log(await browser.version(),process.platform,process.arch)
    if(realTab) {
      await shareSource(browser)
      console.log('Chrome tab 2560x'+tabHeight)
    }
    const page=await browser.newPage()
    page.on('console',msg=>{if(process.env.DEBUG_MEDIA || msg.text().startsWith('stats ')) console.error(msg.text())})
    page.on('pageerror',e=>console.error(e.message))
    await page.goto('http://127.0.0.1:'+vite.httpServer.address().port+'/manifest.webmanifest')
    await page.evaluate(()=>{document.head.innerHTML='<link rel="icon" href="data:,">'})
    const sequence=realTab ? Array(Number(process.env.FLOW_SHARE_RUNS||6)).fill('auto')
      : process.env.FLOW_ROUTER_BASELINE==='1'?['clear','smooth']:['clear','smooth','smooth','clear','clear','smooth']
    let failed=0
    for(const [id,profile] of sequence.entries()) {
      const room=String(123456780+id)
      const result=await page.evaluate(async({room,sfuUrl,tokens,profile,realTab,id,cycles,timing,instantSwitch})=>{
        const {SFUClient}=await import('/src/utils/sfu-client.js')
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
        const until=async condition=>{
          const end=performance.now()+12000
          while(!condition()) {if(performance.now()>end) throw Error('timeout: '+condition); await wait(15)}
        }
        const video=document.createElement('video')
        video.muted=true
        video.width=720
        document.body.append(video)
        const [rx,tx]=tokens.map(ticket=>{
          const c=new SFUClient({roomId:room,ticket,sfuUrl,skipIce:true})
          c.config={iceServers:[]}
          return c
        })
        const sound=new AudioContext()
        const dest=sound.createMediaStreamDestination(),tone=sound.createOscillator()
        tone.connect(dest);tone.start()
        let timer,frames=0,first,gap=0,last
        const observed=new Set()
        const canvas=document.createElement('canvas')
        const pixel=document.createElement('canvas').getContext('2d',{willReadFrequently:timing})
        const delays=[]
        let measure=false,invalid=0
        if(timing){pixel.canvas.width=24;pixel.canvas.height=2}
        function sampleDelay(){
          const now=Math.floor(performance.timeOrigin+performance.now())
          const scale=video.videoWidth/2560
          pixel.drawImage(video,768*scale,32*scale,768*scale,64*scale,0,0,24,2)
          const data=pixel.getImageData(0,0,24,2).data
          let word=0
          for(let i=0;i<24;i++){
            const contrast=data[4*i]-data[4*(i+24)]
            if(Math.abs(contrast)<128){invalid++;return}
            if(contrast>0) word|=1<<i
          }
          if(((word>>16)^((word>>8)&255)^(word&255))!==0xa5){invalid++;return}
          delays.push((now-(word&65535))&65535)
        }
        const original=navigator.mediaDevices.getDisplayMedia
        const started=performance.now()
        try{
          rx.onRemoteStream=(_,stream)=>{
            if(stream.getVideoTracks().length){
              video.srcObject=new MediaStream([stream.getVideoTracks()[0]])
              const frame=t=>{
                if(first==null) first=t
                if(last!=null) gap=Math.max(gap,t-last)
                last=t; frames++
                observed.add(video.videoWidth+'x'+video.videoHeight)
                if(measure) sampleDelay()
                video.requestVideoFrameCallback(frame)
              }
              video.requestVideoFrameCallback(frame)
              video.play().catch(err=>console.error(err.message))
            }
          }
          await rx.connect();await rx.publish()
          await until(()=>rx.pc.connectionState==='connected')
          tx.localStream=dest.stream
          await tx.connect();await tx.publish()
          const stats=async kind=>Array.from((await rx.pc.getStats()).values()).find(x=>x.type==='inbound-rtp' && x.kind===kind)
          const deadline=performance.now()+10000
          while(!((await stats('audio'))?.packetsReceived>0)) {
            if(performance.now()>deadline) throw Error('audio timeout')
            await wait(20)
          }
          const firstAudio=Math.round(performance.now()-started)
          const pc=tx.pc
          if(realTab) navigator.mediaDevices.getDisplayMedia=async options=>{
            // Keep the receiver visible for requestVideoFrameCallback.
            const controller=new CaptureController()
            controller.setFocusBehavior('no-focus-change')
            return original.call(navigator.mediaDevices,{...options,controller})
          }
          else navigator.mediaDevices.getDisplayMedia=async ({video:v})=>{
            canvas.width=v.width.ideal;canvas.height=v.height.ideal
            const g=canvas.getContext('2d')
            g.fillStyle='white';g.fillRect(0,0,canvas.width,canvas.height)
            g.fillStyle='black';g.font='16px monospace'
            for(let i=0;i<30;i++)g.fillText('Flow 2026   |   48.09 ms    48.90 ms    80.94 ms    XyZ '+i,40,50+25*i)
            let position=0
            const stream=canvas.captureStream(v.frameRate.ideal)
            timer=setInterval(()=>{
              g.fillStyle='white';g.fillRect(0,830,canvas.width,150)
              g.fillStyle='#1864ed';g.fillRect(position++*17%(canvas.width-150),835,150,120)
            },Math.floor(1000/v.frameRate.ideal))
            return stream
          }
          const start=performance.now()
          await tx.startScreenShare({profile})
          try { await until(()=>frames>0) } catch(err){
            const out=Array.from((await tx.pc.getStats()).values()).find(x=>x.type==='outbound-rtp'&&x.kind==='video')
            return {profile,error:'no frame within 12s',sent:out?.framesSent||0,received:(await stats('video'))?.framesDecoded||0,
              videoMids:[tx,rx].map(c=>c.pc.getTransceivers().find(t=>t.receiver.track.kind==='video')?.mid)}

          }
          if(realTab) {
            const track=tx.videoSender.track
            if(track.getSettings().displaySurface!=='browser' || document.hidden) throw Error('expected local tab and visible receiver')
            if(cycles) {
              const receiverPC=rx.pc
              const a0=await stats('audio')
              await tx.stopScreenShare()
              await wait(500)
              const paused=await stats('video'),a1=await stats('audio')
              await wait(800)
              const still=await stats('video'),a2=await stats('audio')
              const startAgain=performance.now(),prior=frames
              await tx.startScreenShare({profile:'clear'})
              await until(()=>frames>prior+3 && video.videoWidth===2560)
              const a3=await stats('audio')
              return {run:id+1,profile:'resume',ended:track.readyState==='ended',
                pausedFrames:still.framesDecoded-paused.framesDecoded,
                audio:[a1.packetsReceived-a0.packetsReceived,a2.packetsReceived-a1.packetsReceived,a3.packetsReceived-a2.packetsReceived],
                sameConnection:pc===tx.pc && receiverPC===rx.pc,msToFourFrames:Math.round(performance.now()-startAgain),
                dims:[video.videoWidth,video.videoHeight]}
            }
            const measurements=[]
            // As in the frame-rate run, allow auto to settle for its 800 ms
            // warm-up and 1800 ms sampling window before changing profile.
            if(timing && !instantSwitch) await wait(2600)
            for(const key of timing ? ['clear'] : id%2===0 ? ['auto','clear','smooth'] : ['auto','smooth','clear']){
              const switching=await stats('audio')
              gap=0
              if(key!=='auto') await tx.setScreenShareProfile(key)
              await wait(key==='auto'?800:1200)
              const {width,height,frameRate}=track.getSettings()
              const s0=await stats('video'),a0=await stats('audio'),t0=performance.now()
              const before=frames
              const switchGapMs=Math.round(Math.max(gap,performance.now()-last))
              observed.clear()
              gap=0
              measure=timing
              await wait(key==='auto'?1800:6000)
              measure=false
              const s1=await stats('video'),a1=await stats('audio'),seconds=(performance.now()-t0)/1000
              const shown=frames-before
              const maxFrameGapMs=Math.round(Math.max(gap,performance.now()-last))
              const report=await tx.pc.getStats()
              const out=Array.from(report.values()).find(x=>x.type==='outbound-rtp'&&x.kind==='video')
              measurements.push({run:id+1,profile:key,...(key==='auto'?{firstFrameMs:Math.round(first-start)}:{switchGapMs}),
                ...(timing?{delayMs:delays,invalid}:{}),
                warmupAudioPackets:a0.packetsReceived-switching.packetsReceived,
                capture:[width,height,frameRate],dims:[video.videoWidth,video.videoHeight],
                seen:[...observed],seconds:+seconds.toFixed(3),fps:+((s1.framesDecoded-s0.framesDecoded)/seconds).toFixed(2),
                shownFps:+(shown/seconds).toFixed(2),maxFrameGapMs,
                kbps:Math.round((s1.bytesReceived-s0.bytesReceived)*8/seconds/1000),
                audioPackets:a1.packetsReceived-a0.packetsReceived,sameConnection:pc===tx.pc,
                sameTrack:tx.videoSender.track===track,codec:report.get(out.codecId)?.mimeType,
                limitation:out.qualityLimitationReason,encoder:out.encoderImplementation,
                freezes:s1.freezeCount-s0.freezeCount,lost:s1.packetsLost-s0.packetsLost})
            }
            return measurements
          }
          await wait(800)
          const s0=await stats('video'),a0=await stats('audio'),t0=performance.now()
          gap=0
          await wait(6000)
          const s1=await stats('video'),a1=await stats('audio'),seconds=(performance.now()-t0)/1000
          const dims=[video.videoWidth,video.videoHeight]
          pixel.canvas.width=560;pixel.canvas.height=750
          pixel.drawImage(video,0,0,canvas.width,canvas.height)
          const src=canvas.getContext('2d').getImageData(0,30,560,720).data
          const dst=pixel.getImageData(0,30,560,720).data
          let n=0,correct=0
          for(let i=0;i<src.length;i+=4) if(src[i]<100){n++;if(dst[i]<128)correct++}
          return {profile,firstAudioMs:firstAudio,firstFrameMs:Math.round(first-start),dims,
            fps:+((s1.framesDecoded-s0.framesDecoded)/seconds).toFixed(2),
            kbps:Math.round((s1.bytesReceived-s0.bytesReceived)*8/seconds/1000),
            maxFrameGapMs:Math.round(gap),darkRetainedPct:+(correct*100/n).toFixed(2),
            audioPackets:a1.packetsReceived-a0.packetsReceived,sameConnection:pc===tx.pc}
        } finally{
          clearInterval(timer);navigator.mediaDevices.getDisplayMedia=original
          tx.disconnect();rx.disconnect();video.srcObject=null;video.remove();tone.stop();await sound.close()
        }
      },{room,sfuUrl,profile,realTab,id,cycles,timing,instantSwitch,tokens:[ticket(room,1),ticket(room,2)]})
      if(realTab && Array.isArray(result)) {
        for(const r of result) {
          console.log(JSON.stringify(r))
          const expected=r.profile==='clear'?'2560x'+tabHeight:(tabHeight===1600?'1728x1080':'1920x1080')
          if((timing && (r.delayMs.length<120 || r.invalid>r.delayMs.length/100)) ||
            !r.sameConnection || !r.sameTrack || r.audioPackets<=0 || r.warmupAudioPackets<=0 ||
            r.seen.length!==1 || r.seen[0]!==expected || r.shownFps<(r.profile==='auto'?10:24)) failed++
        }
        continue
      }
      console.log(JSON.stringify(result))
      if(cycles && result.profile==='resume'){
        if(!result.ended || result.pausedFrames!==0 || result.audio.some(n=>n<=0) ||
          !result.sameConnection || result.dims[1]!==tabHeight) failed++
        continue
      }
      if(realTab) {failed++;continue}
      if(result.error && process.env.FLOW_ROUTER_BASELINE==='1') continue
      assert(result.audioPackets>0 && result.fps>0 && result.sameConnection)
    }
    assert.equal(failed,0,'tab capture, frame rate or audio regression')
  }finally{
    await browser?.close()
    await vite?.close()
    child.stdin.end()
    await closed
    for(const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir,name))
    fs.rmdirSync(dir)
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
