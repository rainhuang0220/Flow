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

// Real browser and Go SFU with a local in-memory verifier and an HTTP fixture.
// Each participant has an isolated storage context. No physical devices.
async function lab(work, {directionFault=false,shaped=false,onServerLine}={}) {
  const {createServer} = await import('vite')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'flow-quality-'))
  const bin=path.join(dir,'capacity')
  let vite, browser, child, closed
  try {
    const cwd=path.resolve(__dirname,'../../../sfu')
    const build=['build','-o',bin]
    const sentinel=path.join(dir,'pause-a-to-c')
    const weak=path.join(dir,'weak')
    if(shaped){
      assert(!directionFault)
      const overlay=path.join(dir,'link.json')
      fs.writeFileSync(overlay,JSON.stringify({Replace:{
        [path.join(cwd,'internal/ice/engine.go')]:path.join(__dirname,'link.go.txt')
      }}))
      build.push('-overlay',overlay)
    }
    if(directionFault){
      // Inject a packet drop only in this disposable Go build, after the
      // publisher counter and subscription check. No production fault API.
      const src=path.join(cwd,'internal/router/router.go')
      const tmp=path.join(dir,'router.go')
      const overlay=path.join(dir,'overlay.json')
      const original=fs.readFileSync(src,'utf8')
      const anchor='if err := item.local.WriteRTP(out); err != nil {'
      assert.equal(original.split(anchor).length,2)
      const pause=`if ts.publisherPID == 1 && ts.kind == webrtc.RTPCodecTypeAudio {
        if dest := r.GetPeer(item.id); dest != nil && dest.ParticipantID == 3 {
          if _, err := os.Stat(${JSON.stringify(sentinel)}); err == nil { continue }
        }
      }`
      fs.writeFileSync(tmp,original.replace('import (','import (\n "os"').replace(anchor,pause+'\n'+anchor))
      fs.writeFileSync(overlay,JSON.stringify({Replace:{[src]:tmp}}))
      build.push('-overlay',overlay)
    }
    execFileSync('go',[...build,'./cmd/capacity'],{cwd})
    child=spawn(bin,['-server'],{stdio:['pipe','pipe','ignore'],env:{...process.env,FLOW_LAB_WEAK:weak}})
    closed=once(child,'close')
    const lines=createInterface({input:child.stdout})
    if(onServerLine)lines.on('line',onServerLine)
    const [line]=await Promise.race([once(lines,'line'),closed.then(()=>{throw Error('SFU unavailable')})])
    assert(/^url=http:\/\/127\.0\.0\.1:\d+$/.test(line))
    const endpoint=line.slice(4)
    vite=await createServer({logLevel:'silent',optimizeDeps:{include:['element-plus/es','element-plus/es/components/base/style/css','element-plus/es/components/icon/style/css']},cacheDir:path.join(dir,'cache'),server:{host:'127.0.0.1',port:0,hmr:false}})
    await vite.listen()
    const origin='http://127.0.0.1:'+vite.httpServer.address().port
    browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio','--autoplay-policy=no-user-gesture-required']})
    const modes=new Map(), rosters=new Map()
    async function seat(id,room,options={}) {
      const context=await browser.createBrowserContext()
      try{return await setup(context,id,room,options)}
      catch(error){
        await context.close().catch(()=>{})
        throw error
      }
    }
    async function setup(context,id,room,{mark=()=>{},hosted=false,fault='',prepare=false,width=1280,height=800,liveRoster=false}) {
      const page=await context.newPage()
      // Captions require both a room membership and a matching floor identity.
      // Keep this opt-in for tests that deliberately simulate missing metadata.
      if(liveRoster&&!rosters.has(room))rosters.set(room,new Map())
      const roster=liveRoster?rosters.get(room):null
      const leave=()=>{if(roster?.get(id)===page)roster.delete(id)}
      if(roster)page.once('close',leave)
      page.setDefaultTimeout(12000)
      await page.setViewport({width,height})
      await page.exposeFunction('markPhase', (gen,event)=>mark(joins,event))
      const ws=endpoint.replace('http','ws')+'/ws'
      await page.evaluateOnNewDocument(({id,ws,fault})=>{
        Object.entries({token:'test',userId:String(id),username:'seat'+id,displayName:'seat'+id,role:'USER'}).forEach(([k,v])=>localStorage.setItem(k,v))
        let generation=0
        window.tracks=new Set()
        const remember=stream=>{for(const t of stream.getTracks()){tracks.add(t);t.addEventListener('ended',()=>tracks.delete(t))}return stream}
        window.WebSocket=class extends WebSocket {
          constructor(url,...args){
            if (!String(url).includes('/sfu/')) { super('ws://127.0.0.1:1');return }
            super(ws+new URL(url).search)
            const gen=++generation
            this.addEventListener('message',e=>{
              const type=JSON.parse(e.data).type
              if(type==='joined') markPhase(gen,'joined')
              if(type==='answer' && fault==='answer') e.stopImmediatePropagation()
            })
          }
        }
        window.RTCPeerConnection=class extends RTCPeerConnection{
          constructor(config){
            super({...config,iceServers:[]})
            const gen=generation
            this.addEventListener('connectionstatechange',()=>{if(this.connectionState==='connected') markPhase(gen,'media')})
          }
        }
        const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        navigator.mediaDevices.getUserMedia=async c=>{
          if(fault==='mic'){markPhase(generation,'micDenied');throw new DOMException('denied','NotAllowedError')}
          return remember(await gum(c))
        }
        navigator.mediaDevices.getDisplayMedia=async ()=>{
          const c=document.createElement('canvas')
          c.width=640;c.height=360
          const g=c.getContext('2d')
          const stream=remember(c.captureStream(5))
          const timer=setInterval(()=>{
            if(!stream.active){clearInterval(timer);return}
            g.fillStyle='#124';g.fillRect(0,0,640,360)
            g.fillStyle='#fff';g.fillText(String(performance.now()),100,70)
          },200)
          return stream
        }
        const play=HTMLMediaElement.prototype.play
        HTMLMediaElement.prototype.play=function(){
          const gen=generation
          if(this.tagName==='AUDIO' && this.srcObject) {
            if(fault==='play'){markPhase(gen,'blocked');return Promise.reject(new DOMException('blocked','NotAllowedError'))}
            this.addEventListener('playing',()=>markPhase(gen,'playing'),{once:true})
          }
          if(this.tagName==='VIDEO' && this.srcObject) this.requestVideoFrameCallback?.(()=>markPhase(gen,'firstFrame'))
          return play.call(this)
        }
        window.activeTracks=()=>{
          // Calling stop() locally does not emit an ended event.
          for(const t of tracks)if(t.readyState==='ended')tracks.delete(t)
          return tracks.size
        }
        window.addEventListener('keydown',e=>{if(e.isTrusted && e.code==='F8')markPhase(generation,'heard')})
      },{id,ws,fault})
      let joins=0
      const http=await page.createCDPSession()
      await http.send('Fetch.enable',{patterns:[{urlPattern:origin+'/api/*'},{urlPattern:origin+'/sfu/health'}]})
      http.on('Fetch.requestPaused',({requestId,request})=>{
        const p=new URL(request.url).pathname
        const ok=data=>http.send('Fetch.fulfillRequest',{requestId,responseCode:200,
          responseHeaders:[{name:'Content-Type',value:'application/json'}],
          body:Buffer.from(JSON.stringify({code:200,data})).toString('base64')}).catch(()=>{})
        if(p.endsWith('/mode'))modes.set(room,JSON.parse(request.postData).mode)
        const mode=modes.get(room) || (hosted?'hosted':'open')
        if(p.endsWith('/room/'+room))return ok({roomId:room,roomName:'Review',status:1,hostId:1,mode})
        if(/\/(join|ticket)$/.test(p)){
          joins++
          roster?.set(id,page)
          mark(joins,'auth')
          return ok({joinToken:ticket(room,id),participantId:id,displayName:'seat'+id})
        }
        if(roster && p.endsWith('/meeting/leave'))leave()
        if(roster && p.endsWith('/meeting/participants/'+room))return ok([...roster.keys()].map(pid=>({
          id:pid,userId:pid,displayName:'seat'+pid,state:'CONNECTED'
        })))
        if(/\/(mode|floor)$/.test(p))return ok({mode,you:{participantId:roster?id:undefined,host:id===1,holdsFloor:hosted&&id===1,holdsScreen:hosted&&id===1},hands:[],screenRequests:[],mediaApplied:true,
          floorParticipantId:hosted?1:null,screenParticipantId:hosted?1:null,floorGen:1,screenGen:1})
        if(p.endsWith('/mine'))return ok({records:[],total:0})
        if(p.endsWith('/ice'))return ok({iceServers:[]})
        return ok([])
      })
      const enter=async()=>{
        mark(joins+1,'click')
        await page.goto(origin+'/meeting/'+room+(prepare?'?prepare=1':''))
      }
      const connected=()=>page.waitForFunction(()=>window.__sfu?.pc?.connectionState==='connected' && document.querySelector('[data-testid=conn-chip].connected'))
      return {page,enter,connected,context,home:()=>page.goto(origin+'/'),joins:()=>joins}
    }
    async function hostedGrant(room){
      const result=await fetch(endpoint+'/internal/rooms/'+room+'/grant',{method:'POST',headers:{'X-Flow-Internal':'capacity-internal','Content-Type':'application/json'},
        body:JSON.stringify({mode:'hosted',floorParticipantId:1,screenParticipantId:1,hostParticipantId:1,floorGen:1,screenGen:1})})
      assert.equal(result.status,200)
    }
    const pauseAudio=paused=>{
      assert(directionFault)
      if(paused)fs.writeFileSync(sentinel,'')
      else fs.unlinkSync(sentinel)
    }
    function setWeak(enabled){
      assert(shaped)
      if(enabled)fs.writeFileSync(weak,'')
      else fs.rmSync(weak,{force:true})
    }
    await work({origin,browser,seat,hostedGrant,pauseAudio,setWeak})
  } finally {
    const chrome=browser?.process()
    await browser?.close()
    // macOS Crashpad can inherit the browser's stderr after Chrome exits.
    // Leave it alone, but don't keep the test runner alive for that pipe.
    chrome?.stderr?.unref?.()
    chrome?.stdout?.unref?.()
    await vite?.close()
    child?.stdin.end()
    await closed
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
module.exports={lab}
