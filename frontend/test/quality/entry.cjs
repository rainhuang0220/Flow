// Exercise browser permissions, recovery and narrow layouts without physical media.
const {lab}=require('./local.cjs')
const assert=require('node:assert/strict')
const sizes=[[320,568],[375,812],[820,1180],[1360,840]]
const errors=[['NotAllowedError','网站权限'],['NotReadableError','占用麦克风'],['NotFoundError','未检测到麦克风'],['OverconstrainedError','无法打开所选麦克风']]
lab(async({seat})=>{
  for(const [i,[width,height]] of sizes.entries()){
    const s=await seat(1,String(826000000+i),{prepare:true,width,height})
    const {page}=s
    page.setDefaultTimeout(20000)
    await page.evaluateOnNewDocument(name=>{
      const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia=async opts=>{
        navigator.mediaDevices.getUserMedia=gum
        throw new DOMException('fixture',name)
      }
    },errors[i][0])
    await s.enter()
    await page.waitForSelector('.mp-card')
    await page.evaluate(()=>document.documentElement.style.fontSize='200%')
    await page.click('.mp-tools button')
    await page.waitForFunction(text=>document.body.innerText.includes(text),{},errors[i][1])
    assert.equal(s.joins(),0)
    await page.click('.mp-tools button')
    await page.waitForSelector('.mp-live')
    assert.equal(await page.evaluate(()=>activeTracks()),1)
    await page.focus('.mp-btn-primary')
    await page.keyboard.press('Enter')
    await s.connected()
    assert.equal(s.joins(),1)
    assert.equal(await page.evaluate(()=>activeTracks()),0)
    const mic='button[aria-label="麦克风"]'
    for(const value of [true,false]){
      await page.focus(mic)
      await page.keyboard.press('Space')
      await page.waitForSelector(mic+'[aria-pressed='+value+']')
    }
    const chat='[data-testid=chat-btn]',draft='[data-testid=chat-draft]'
    await page.click(chat)
    await page.waitForSelector(draft)
    await page.$eval('.drawer.open',async el=>{
      await new Promise(requestAnimationFrame)
      await Promise.allSettled(el.getAnimations().map(a=>a.finished))
    })
    await page.focus(draft)
    await page.$eval(draft,el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})))
    await page.keyboard.sendCharacter('修改图二')
    await page.keyboard.press('Enter')
    assert.equal(await page.$eval(draft,t=>t.value.trim()),'修改图二')
    assert.equal(await page.$('.chat-text'),null)
    await page.$eval(draft,el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})))
    await page.evaluate(()=>new Promise(r=>setTimeout(r,10)))
    assert(await page.$eval('[data-testid=chat-send]',el=>{
      const b=el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
    }),'chat send hit target')
    await page.click('[data-testid=chat-send]')
    await page.waitForSelector('.chat-text')
    await page.keyboard.press('Escape')
    if(await page.$(draft))await page.click('[data-testid=drawer-close]')
    await page.waitForSelector(draft,{hidden:true})
    const share='[data-testid=share-btn]'
    await page.click(share)
    await page.waitForSelector('.tile.screen video')
    await page.click('[aria-label="全屏观看我的共享"]')
    await page.click('.fs-overlay .fs-act[aria-pressed]')
    await page.waitForSelector('.fs-overlay .fs-act[aria-pressed=true]')
    const box=await (await page.$('.fs-overlay canvas.anno-cv')).boundingBox()
    assert(box.width>0 && box.height>0)
    await page.mouse.move(box.x+box.width*.3,box.y+box.height*.5)
    await page.mouse.down()
    await page.mouse.move(box.x+box.width*.65,box.y+box.height*.5,{steps:10})
    await page.mouse.up()
    assert(await page.$eval('.fs-overlay canvas.anno-cv',c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(n=>n)))
    await page.click('.fs-act.strong')
    await page.waitForSelector('.fs-overlay',{hidden:true})
    await page.click(share)
    await page.waitForSelector('.tile.screen video',{hidden:true})
    await page.click('.leave-btn')
    await page.waitForSelector('.fb-actions .primary')
    await page.click('.fb-actions .primary')
    await page.waitForFunction(()=>location.pathname==='/')
    assert.equal(await page.evaluate(()=>activeTracks()),0)
    await s.context.close()
    console.log('PASS',width,height,errors[i][0],'retry, mute, IME, chat, share, annotation, leave')
  }
}).catch(e=>{console.error(e);process.exitCode=1})
