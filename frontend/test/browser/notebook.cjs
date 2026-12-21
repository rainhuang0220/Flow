// Run in frontend. Optional FLOW_CAPTIONS_DIR + FLOW_SPEECH_WAV exercise real
// model inference on a synthetic recording. No physical microphone access.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const delay = ms => new Promise(resolve => setTimeout(resolve,ms))

async function run() {
  const {createServer} = await import('vite')
  const models = process.env.FLOW_CAPTIONS_DIR
  const wav = process.env.FLOW_SPEECH_WAV
  const errors = []
  const app = await createServer({server:{host:'127.0.0.1',port:0},plugins:[{
    name:'local-speech-fixture',
    configureServer(server) {
      server.middlewares.use((req,res,next)=>{
        const url = new URL(req.url,'http://localhost')
        const ok = data => { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({code:200,data})) }
        if (url.pathname.startsWith('/api/')) {
          req.on('data',chunk=>{ if (String(chunk).includes('我的手记')) errors.push('note leaked') })
          if (url.pathname.includes('/room/')) return ok({roomId:'123456789',roomName:'实验室周会',status:1,hostId:1,mode:'open'})
          if (url.pathname.endsWith('/join')) return ok({joinToken:'ticket',participantId:1,displayName:'rain'})
          if (url.pathname.endsWith('/floor')) return ok({mode:'open',you:{host:true},hands:[],screenRequests:[],mediaApplied:true})
          if (url.pathname.endsWith('/ice')) return ok({iceServers:[]})
          if (url.pathname.endsWith('/mine')) return ok({records:[],total:0})
          return ok([])
        }
        if (url.pathname === '/sfu/health') return ok({})
        next()
      })
      if (models) server.middlewares.use('/captions-v1/',(req,res) => {
        const name = path.basename(req.url)
        if (!/^[\w.-]+\.(wasm|js|json|bin)$/.test(name) || !fs.existsSync(path.join(models,name))) {
          res.statusCode = 404; res.end(); return
        }
        res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('wasm')?'application/wasm':'application/octet-stream')
        fs.createReadStream(path.join(models,name)).pipe(res)
      })
    }
  }]})
  let browser
  try {
    await app.listen()
    const base = 'http://127.0.0.1:' + app.httpServer.address().port
    browser = await puppeteer.launch({
      executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args:['--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required']
    })
    const page = await browser.newPage()

    page.setDefaultTimeout(10000)
    page.on('pageerror',e=>{console.error(e);errors.push(e.message)})
    page.on('dialog', d => d.accept())
    await require('./fixture-socket.cjs')(page,1920,1080)
    await page.evaluateOnNewDocument(bytes => {
      localStorage.setItem('flow.tabKeys','on')
      navigator.mediaDevices.getUserMedia = async () => {
        if (!bytes) throw new DOMException('test','NotAllowedError')
        const ctx = new AudioContext()
        const dest = ctx.createMediaStreamDestination()
        const node = ctx.createBufferSource()
        node.buffer = await ctx.decodeAudioData(Uint8Array.from(atob(bytes),x=>x.charCodeAt(0)).buffer)
        node.connect(dest)
        node.start(ctx.currentTime + 0.35)
        window.mic = dest.stream
        return dest.stream
      }
      window.files = []
      window.exports = []
      HTMLAnchorElement.prototype.click = async function () {
        if (this.download) {
          const blob=await (await fetch(this.href)).blob()
          if (this.download.endsWith('.md')) window.exports.push(await blob.text())
          const reader=new FileReader()
          reader.onload=()=>window.files.push({name:this.download,url:reader.result})
          reader.readAsDataURL(blob)
        }
      }
    },wav ? fs.readFileSync(wav).toString('base64') : '')
    await page.setViewport({width:1360,height:840})
    await page.goto(base+'/meeting/123456789')
    await page.waitForSelector('[data-testid=conn-chip].connected',{timeout:15000})
    const key = async k=>{await page.keyboard.down('Alt');await page.keyboard.press('Key'+k);await page.keyboard.up('Alt')}
    if (!models && !wav) {
      await page.evaluate(()=>{
        window.pick = navigator.mediaDevices.getDisplayMedia
        navigator.mediaDevices.getDisplayMedia = async()=>{throw new DOMException('test','NotAllowedError')}
      })
      await key('X')
      await page.waitForFunction(()=>document.querySelector('.book > small[role=alert]')?.textContent.includes('已取消'))
      assert.equal(await page.$$eval('.thumb img',xs=>xs.length),0)
      await page.evaluate(()=>{navigator.mediaDevices.getDisplayMedia=window.pick})
      console.log('PASS: cancelled window picker leaves no image')
      // No active screen share. Pick a temporary window and verify release.
      await key('X')
      await page.waitForFunction(()=>document.querySelector('.thumb img') && document.querySelector('.book small')?.textContent==='本机已保存')
      assert(await page.evaluate(()=>window.__flowShareTrack.readyState==='ended'))
      await key('N')
      await delay(350)
      await page.click('.shot .note-bar button:last-child')
      await page.waitForFunction(()=>!document.querySelector('.thumb img'))
      await page.keyboard.press('Escape')
      await delay(350)
      console.log('PASS: temporary source released, screenshot removed')
    }
    await page.evaluate(()=>document.activeElement.blur())
    await page.keyboard.press('Tab')
    await page.waitForFunction(()=>document.activeElement===document.querySelector('.book > textarea'))
    await page.keyboard.down('Shift')
    await page.keyboard.press('Tab')
    await page.keyboard.up('Shift')
    await delay(410)
    assert(!await page.$('.listening'))
    await page.focus('.book > textarea')
    await page.keyboard.press('Tab')
    await page.waitForSelector('.drawer.open',{hidden:true})
    await page.waitForFunction(()=>document.activeElement===document.querySelector('.note-dock'))
    await page.keyboard.press('Tab')
    assert(!await page.$('.drawer.open .book'))
    assert(!await page.evaluate(()=>document.activeElement===document.body))
    console.log('PASS: opted-in Tab shortcut closes to the dock and allows focus to advance')
    await delay(340)
    await page.click('.note-dock')
    await page.waitForFunction(()=>document.activeElement===document.querySelector('.book > textarea'))
    await page.keyboard.press('Tab')
    await page.waitForSelector('.drawer.open',{hidden:true})
    await delay(330)
    await page.click('[data-testid=share-btn]')
    await page.waitForFunction(()=>document.querySelector('.tile.screen video')?.videoWidth)
    await delay(450)
    await page.evaluate(()=>{
      const layer = document.querySelector('.tile.screen canvas')
      const ctx = layer.getContext('2d')
      ctx.fillStyle = '#ff0000'
      ctx.fillRect(layer.clientWidth/2-60,layer.clientHeight/2-60,120,120)
    })
    const captureStart=Date.now()
    await key('X')
    await page.waitForFunction(()=>document.querySelector('.thumb img') && document.querySelector('.book small')?.textContent==='本机已保存')
    console.log('shot to local commit (ms)',Date.now()-captureStart)
    await key('N')
    await delay(380)
    await page.waitForSelector('.book textarea',{visible:true})
    await page.focus('.book textarea')
    await page.keyboard.press('End')
    await page.keyboard.sendCharacter('# 我的手记\n只改图三的纵轴单位。\n')
    await page.waitForFunction(()=>document.querySelector('.book small')?.textContent==='本机已保存')
    await page.keyboard.down('Meta')
    await page.keyboard.press('KeyS')
    await page.keyboard.up('Meta')
    await page.waitForFunction(()=>document.querySelector('.book [role=status]').textContent.includes('已保存到本机'))
    assert.equal(await page.evaluate(()=>window.files.length),0)
    assert.equal(await page.evaluate(()=>window.__flowShareTrack.readyState),'live')
    console.log('PASS: Cmd+S saves in the meeting without exporting or stopping the share')
    const result = await page.evaluate(async()=>{
      const {readBook,blank}=await import('/src/notebook/book.js')
      const b = await readBook(blank('1','123456789','test'))
      const img = await createImageBitmap(b.shots[0].blob)
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.canvas.width = img.width; ctx.canvas.height = img.height
      ctx.drawImage(img,0,0)
      return [b.body, img.width, ...ctx.getImageData(img.width/2,img.height/2,1,1).data]
    })
    console.log('snapshot',result)
    assert.match(result[0],/我的手记/)
    assert.equal(result[1],1920)
    assert(result[2]>150)
    if (process.env.FLOW_SCREENSHOT) {
      await delay(2600)
      await page.screenshot({path:process.env.FLOW_SCREENSHOT})
      await page.click('.file-actions button:last-of-type')
      await page.waitForSelector('.book .export-options[open]')
      await page.screenshot({path:process.env.FLOW_SCREENSHOT.replace(/\.png$/, '-export.png')})
      await page.keyboard.press('Escape')
      await page.waitForSelector('.book dialog[open]',{hidden:true})
      assert(await page.$('.drawer.open'))
    }
    await page.evaluate(async()=>{
      const {persist,newTranscript} = await import('/src/captions/archive.js')
      const document = newTranscript('1','123456789','fixture')
      document.rows = [{kind:'segment',speaker:'Alice',text:'第 2 张图',correction:'第三张图',startMs:0,endMs:1000},{kind:'segment',speaker:'Bob',text:'改为周四，只改单位。',startMs:1100,endMs:3000}]
      await persist(document,true)
    })
    await page.click('.shot .note-bar button:nth-of-type(2)')
    await page.waitForSelector('.book dialog label select:not([aria-label]) option:nth-child(3)')
    await page.$eval('.book dialog label select:not([aria-label])',el=>{el.selectedIndex=1;el.dispatchEvent(new Event('change'))})
    await page.waitForFunction(()=>document.querySelector('.review')?.textContent.includes('改口'))
    await page.$$eval('.book dialog label select',els=>{els[1].selectedIndex=1;els[1].dispatchEvent(new Event('change'))})
    await page.type('.book dialog textarea','更新图三的纵轴单位')
    await page.waitForFunction(()=>document.querySelector('.review')?.textContent.includes('限制条件'))
    assert(await page.$eval('.book dialog .main',e=>e.disabled))
    await page.type('.book dialog [aria-label="修改位置"]','第 2 页 · 图三纵轴')
    await page.type('.book dialog [aria-label="如何验收"]','纵轴有 ms，其他图和数值不变')
    await page.click('.book dialog .main')
    await page.waitForFunction(()=>window.exports.length===1)
    const exported=await page.evaluate(()=>window.exports[0])
    assert(exported.includes('改为周四'))
    assert(exported.includes('第 2 页 · 图三纵轴') && exported.includes('纵轴有 ms，其他图和数值不变'))
    assert(exported.includes('第 2 张图') && exported.includes('第三张图'))
    assert(exported.includes('data:image/png;base64,') && !exported.includes('我的手记'))
    async function region(index,lo,hi) {
      await page.click('.task-image button:nth-child('+index+')')
      await page.$eval('.task-image canvas',c=>c.scrollIntoView({block:'center'}))
      const {x,y,width,height}=await (await page.$('.task-image canvas')).boundingBox()
      await page.mouse.move(x+lo*width,y+lo*height)
      await page.mouse.down()
      await page.mouse.move(x+hi*width,y+hi*height,{steps:6})
      await page.mouse.up()
    }
    await region(2,.35,.65)
    await region(1,.25,.75)
    await page.click('.book dialog .main')
    await page.waitForFunction(()=>window.exports.length===2)
    const redacted=await page.evaluate(async()=>{
      const file=window.exports[1]
      const urls=file.match(/data:image\/png;base64,[a-zA-Z0-9+/=]+/g)
      const bitmap=await createImageBitmap(await (await fetch(urls[0])).blob())
      const ctx=document.createElement('canvas').getContext('2d')
      ctx.drawImage(bitmap,bitmap.width/2,bitmap.height/2,1,1,0,0,1,1)
      return [urls.length,bitmap.width,...ctx.getImageData(0,0,1,1).data]
    })
    assert.equal(redacted[0],1)
    assert(Math.abs(redacted[1]-960)<8)
    assert.deepEqual(redacted.slice(2),[17,24,39,255])
    await page.click('.book dialog button')
    console.log('PASS: shot, annotation and redacted handoff export')
    if (!models && !wav) {
      await page.click('.book .actions button:nth-child(2)')
      await page.waitForSelector('.book > small[role=alert]')
      if (fs.existsSync('public/captions-v1/manifest.json')) {
        assert.equal(await page.$eval('.book > small[role=alert]',n=>n.textContent),'未取得麦克风权限')
      }
      assert.equal(await page.$eval('.book textarea',n=>n.value),result[0])
      assert.equal(await page.$eval('button[aria-label=麦克风]',n=>n.getAttribute('aria-pressed')),'false')
      console.log('PASS: failed dictation keeps draft and meeting mute')
    }
    if (models && wav) {
      const start = Date.now()
      await key('V')
      await page.waitForFunction(()=>document.querySelector('.listening')?.textContent.includes('正在听写') || document.querySelector('.book>small[role=alert]')?.textContent,{timeout:60000})
      console.log('cold ready (ms)',Date.now()-start)
      await delay(4100)
      await key('V')
      await page.waitForFunction(()=>!document.querySelector('.listening'),{timeout:35000})
      const txt = await page.$eval('.book textarea',n=>n.value)
      console.log('real ASR',Date.now()-start,txt)
      assert.match(txt,/实验报告/)
      assert(await page.evaluate(()=>window.mic.getTracks().every(t=>t.readyState==='ended')))
      await page.focus('.book > textarea')
      await page.keyboard.down('Shift')
      await page.keyboard.down('Tab')
      await page.waitForFunction(()=>document.querySelector('.listening')?.textContent.includes('松开插入'),{timeout:20000})
      await delay(4050)
      await page.keyboard.up('Tab')
      await page.keyboard.up('Shift')
      await page.waitForFunction(()=>!document.querySelector('.listening'),{timeout:35000})
      const twice=await page.$eval('.book textarea',n=>n.value)
      assert.equal(twice.split('实验报告').length,3)
      assert(await page.evaluate(()=>window.mic.getTracks().every(t=>t.readyState==='ended')))
      console.log('PASS: hold Shift+Tab records, release inserts and ends stream')
      const warm=Date.now()
      await key('V')
      await page.waitForFunction(()=>document.querySelector('.listening')?.textContent.includes('正在听写'),{timeout:30000})
      console.log('warm ready (ms)',Date.now()-warm)
      await page.keyboard.press('Escape')
      await page.waitForFunction(()=>window.mic.getTracks().every(t=>t.readyState==='ended'))
      await key('N')
      await delay(320)
      assert.equal(await page.$eval('.book textarea',n=>n.value),twice)
    }
    await page.click('.book .actions button:nth-child(4)')
    await page.click('.book .note-bar button')
    await page.waitForSelector('.reading input')
    await page.click('.reading input')
    await page.waitForFunction(()=>document.querySelector('.book textarea').value.includes('- [x]'))
    assert.equal(await page.$$eval('.reading img',a=>a.length),1)
    await page.click('.book .note-bar button')
    for(const width of [320,390,768,1280]) {
      await page.setViewport({width,height:750})
      await delay(350)
      assert(await page.$eval('.book',el=>el.scrollWidth<=el.clientWidth+1),'overflow '+width)
    }
    await page.waitForFunction(()=>document.querySelector('.book small').textContent==='本机已保存')
    if(models && wav) {
      // Mount the real caption UI with an artificial remote track, independently
      // of meeting microphone permissions and the optional transcription server.
      await page.evaluate(async()=>{
        const {createApp,h} = await import('/node_modules/.vite/deps/vue.js')
        const {default: Captions} = await import('/src/components/PersonalCaptions.vue')
        const root = document.createElement('div')
        document.body.appendChild(root)
        root.id = 'proof'
        const sources = []
        window.captionResults = []
        const app = createApp({render:()=>h(Captions,{
          connected:true,peer:'guest',read:()=>sources,
          onRows:rows=>window.captionResults.push(...rows.map(r=>r.text)),
          onReady:async()=>{
            const stream = await navigator.mediaDevices.getUserMedia({audio:true})
            sources.push({ track: stream.getAudioTracks()[0],meta:{
              displayName:'A',peerId:'host',participantId:99,origin:'remote',trackId:'synthetic',floorGen:0} })
          }
        })})
        app.mount(root)
        Array.from(root.querySelectorAll('button')).find(n=>n.textContent==='开启原文字幕').click()
      })
      await page.waitForFunction(()=>window.captionResults.some(t=>t?.includes('实验报告')),{timeout:30000})
      console.log('PASS: personal captions',await page.evaluate(()=>window.captionResults))
    }
    await page.goto(base+'/history')
    await page.waitForSelector('.archive .chip')
    await page.click('.archive .chip')
    await page.waitForSelector('.book textarea')
    assert.match(await page.$eval('.book textarea',n=>n.value),/我的手记/)
    assert.equal(await page.evaluate(async()=>(await (await import('/src/notebook/book.js')).listBooks('2')).length),0)
    // The old Open shortcut must be left to the browser.
    assert(await page.$eval('.book textarea', el=>['metaKey','ctrlKey'].every(modifier=>
      el.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyO',key:'o',[modifier]:true,bubbles:true,cancelable:true})))))
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'flow-note-'))
    const local=path.join(dir,'demo.md')
    const source='# 评审记录\n下一步\n周四提交报告'
    fs.writeFileSync(local,source)
    try {
      const [picker]=await Promise.all([page.waitForFileChooser(),page.click('.file-actions button:first-of-type')])
      await picker.accept([local])
      await page.waitForFunction(()=>document.querySelector('.book textarea').value.endsWith('提交报告'))
      assert.equal(fs.readFileSync(local,'utf8'),source)
    } finally {
      fs.unlinkSync(local)
      fs.rmdirSync(dir)
    }
    const combo=async (code,mod='Meta')=>{await page.keyboard.down(mod); await page.keyboard.press(code); await page.keyboard.up(mod)}
    const readSaved=()=>page.evaluate(async()=>{
      const {readBook,blank}=await import('/src/notebook/book.js')
      const {body,revision}=await readBook(blank('1','123456789','test'))
      return {body,revision}
    })
    await page.waitForFunction(()=>document.querySelector('.book [role=status]').textContent==='本机已保存')
    await page.focus('.book > textarea')
    const downloads=await page.evaluate(()=>window.files.length)
    for(const mod of ['Meta','Control','button']){
      const current=await readSaved()
      if(mod==='button') await page.click('.file-actions [aria-keyshortcuts]')
      else await combo('KeyS',mod)
      await page.waitForFunction(()=>document.querySelector('.book [role=status]').textContent.includes('已保存到本机'))
      assert.deepEqual(await readSaved(),{body:current.body,revision:current.revision+1})
      assert.equal(await page.evaluate(()=>window.files.length),downloads)
      assert(!await page.$('.book dialog[open]'))
    }
    console.log('PASS: open via visible file picker, Cmd/Ctrl+O unhandled, Cmd/Ctrl+S and Save commit without export')
    await page.$eval('.book textarea',el=>{el.focus();el.setSelectionRange(el.value.length-4,el.value.length)})
    await combo('KeyB')
    await page.waitForFunction(()=>document.querySelector('.book textarea').value.endsWith('**提交报告**'))
    await page.$eval('.book textarea',el=>{const i=el.value.indexOf('下一步');el.setSelectionRange(i,i)})
    for(const n of [1,2,3,4,5,6,2]) {
      await combo('Digit'+n)
      assert((await page.$eval('.book textarea',el=>el.value)).includes('\n'+'#'.repeat(n)+' 下一步'))
    }
    await page.click('.book .note-bar button')
    assert.equal(await page.$eval('.reading h2',n=>n.textContent),'下一步')
    assert.equal(await page.$eval('.reading .bold',n=>n.textContent),'提交报告')
    const sampleDir=process.env.FLOW_EXPORT_DIR
    const exportNote=async format=>{
      await page.click('.file-actions button:last-of-type')
      await page.waitForSelector('.book .export-options[open]')
      await page.click('.book [data-format='+format+']')
    }
    await page.click('.file-actions button:last-of-type')
    await page.waitForSelector('.book .export-options[open]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('.book dialog[open]',{hidden:true})
    assert.equal(await page.evaluate(()=>window.files.length),downloads)
    for (const format of ['md','doc','pdf']) {
      const count=await page.evaluate(()=>window.files.length)
      await exportNote(format)
      await page.waitForFunction(n=>window.files.length>n || document.querySelector('.book > small[role=alert]')?.textContent.includes('失败'),{timeout:45000},count)
      if(await page.evaluate(()=>window.files.length===0 || document.querySelector('.book > small[role=alert]')?.textContent.includes('失败'))) throw Error(await page.$eval('.book > small[role=alert]',n=>n.textContent))
      const file=await page.evaluate(()=>window.files.at(-1))
      assert(file.name.endsWith('.'+format))
      const data=Buffer.from(file.url.split(',')[1],'base64')
      if(format==='md') assert(data.toString().includes('data:image/png;base64,') && data.toString().includes('**提交报告**'))
      if(format==='doc') assert.equal(data.subarray(0,8).toString('hex'),'d0cf11e0a1b11ae1')
      if(format==='pdf') assert.equal(data.subarray(0,5).toString(),'%PDF-')
      if(sampleDir) fs.writeFileSync(path.join(sampleDir,'sample.'+format),data)
      console.log('PASS: export',format,data.length)
    }
    const roundTrip=await page.evaluate(async()=>{
      const {readMarkdown,blocks}=await import('/src/notebook/editor.js')
      const parsed=await readMarkdown(new File([window.exports.at(-1)],'round-trip.md'))
      return [parsed.shots.length,blocks(parsed.body,parsed.shots).filter(b=>b.shot).length]
    })
    assert.deepEqual(roundTrip,[1,1])
    console.log('PASS: import, formatting and embedded image round-trip')
    // Save a realistic sample from the same browser export path for visual checks.
    if(sampleDir) {
      await page.click('.book .note-bar button')
      await page.$eval('.book > textarea',el=>{
        const image=el.value.split('\n').find(l=>l.startsWith('!['))
        el.value=['# 移动端评审随记','第 4 周 · 图表复核','',image,'## 交接事项','- [ ] 小林在**周四 15 点前**更新测试图。','- 只改第三行的单位，保留原始数值。','- 验收时与会上标记的版本逐行核对。','','> 先别发全组，等复核通过后再发。'].join('\n')
        el.dispatchEvent(new Event('input'))
      })
      for(const format of ['md','doc','pdf']) {
        const count=await page.evaluate(()=>window.files.length)
        await exportNote(format)
        await page.waitForFunction(n=>window.files.length>n,{timeout:45000},count)
        const value=await page.evaluate(()=>window.files.at(-1).url)
        fs.writeFileSync(path.join(sampleDir,'sample.'+format),Buffer.from(value.split(',')[1],'base64'))
      }
    }
    await page.click('.book .danger')
    await page.waitForFunction(()=>!document.querySelector('.book'))
    assert.equal(await page.evaluate(async()=>(await (await import('/src/notebook/book.js')).listBooks('1')).length),0)
    const conflict = await page.evaluate(async()=>{
      const {blank,saveBook,readBook,removeBook} = await import('/src/notebook/book.js')
      const a=blank(1,'456','A'), b=blank(1,'456','B')
      a.body='primary'
      await saveBook(a)
      try { await saveBook(b); return false } catch {}
      const kept=await readBook(b)
      await removeBook(kept)
      return kept.body==='primary'
    })
    assert(conflict)
    console.log('PASS: stale revision cannot overwrite saved note')
    assert.deepEqual(errors,[])
    console.log('PASS: narrow layouts, reopen, account isolation and removal')
  } finally { await browser?.close(); await app.close() }
}
run().catch(e=>{console.error(e);process.exitCode=1})
