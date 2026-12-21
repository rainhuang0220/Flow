const {lab}=require('./local.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const mic='button[aria-label="麦克风"]'
const dock='.caption-dock'
const start='.personal > button:not(.primary)'
const warning='[data-testid=caption-interrupted]'

async function workersCleared(page){
  for(let n=0;n<100 && page.workers().length;n++)await wait(100)
  assert.equal(page.workers().length,0)
}

const warnVisible=()=>{
  const el=document.querySelector('[data-testid=caption-interrupted]')
  if(!el)return false
  const style=getComputedStyle(el)
  if(style.display==='none'||style.visibility==='hidden')return false
  const rect=el.getBoundingClientRect()
  return rect.width>0&&rect.height>0
}

lab(async({seat})=>{
  const room='880000009'
  const host=await seat(1,room,{liveRoster:true})
  const guest=await seat(2,room,{liveRoster:true})
  assert.equal(host.page.workers().length,0)
  assert.equal(guest.page.workers().length,0)
  await host.enter()
  await host.connected()
  await guest.enter()
  await guest.connected()
  assert.equal(host.page.workers().length,0)
  assert.equal(guest.page.workers().length,0)
  await guest.page.evaluate(()=>{
    window.__sawCaptionInterrupt=false
    window.__guestSignal=window.__sfu.ws
    window.__sfu.ws.addEventListener('close',()=>{window.__guestSignalClosed=true})
    const scan=()=>{
      const el=document.querySelector('[data-testid=caption-interrupted]')
      if(!el)return
      const style=getComputedStyle(el)
      if(style.display==='none'||style.visibility==='hidden')return
      const rect=el.getBoundingClientRect()
      if(rect.width>0&&rect.height>0)window.__sawCaptionInterrupt=true
    }
    new MutationObserver(scan).observe(document.documentElement,{subtree:true,childList:true,attributes:true})
    scan()
  })
  await host.page.bringToFront()
  host.page.setDefaultTimeout(25000)
  await host.page.click(mic)
  await host.page.waitForSelector(mic+'[aria-pressed=true]')
  await host.page.$eval(dock,el=>el.click())
  await host.page.waitForSelector(start,{visible:true})
  assert.equal(await host.page.$eval(start,el=>el.textContent.trim()),'开启原文字幕')
  await host.page.$eval(start,el=>el.click())
  await host.page.waitForSelector(dock+'[aria-pressed=true]',{timeout:120000})
  assert.ok(host.page.workers().length>=1)
  assert.equal(await host.page.evaluate(()=>!!document.querySelector('[data-testid=caption-interrupted]')),false)
  // Close the host signal socket and wait for the client's next connection.
  await host.page.evaluate(()=>{
    const ws=window.__sfu.ws
    window.__signalGeneration=0
    ws.addEventListener('close',()=>{window.__signalGeneration+=1},{once:true})
    ws.close()
  })
  await host.page.waitForFunction(()=>{
    const sfu=window.__sfu
    const ws=sfu&&sfu.ws
    return window.__signalGeneration>0&&!!ws&&ws.readyState===1&&sfu.pc&&sfu.pc.signalingState==='stable'
  })
  await host.connected()
  assert.equal(await host.page.evaluate(()=>navigator.onLine),true)
  assert.equal(await guest.page.evaluate(()=>window.__guestSignalClosed===true),false)
  assert.equal(await guest.page.evaluate(()=>window.__sfu.ws===window.__guestSignal&&window.__sfu.ws.readyState===1),true)
  await workersCleared(host.page)
  await host.page.waitForFunction(()=>{
    const el=document.querySelector('.caption-dock')
    return !!el&&el.getAttribute('aria-pressed')!=='true'
  })
  await host.page.waitForSelector(warning,{visible:true})
  await wait(4000)
  assert.equal(await host.page.evaluate(warnVisible),true)
  assert.notEqual(await host.page.$eval(dock,el=>el.getAttribute('aria-pressed')),'true')
  assert.equal(host.page.workers().length,0)
  assert.equal(await guest.page.evaluate(()=>window.__sawCaptionInterrupt),false)
  await host.page.click(warning)
  await host.page.waitForFunction(()=>{
    const button=document.querySelector('.personal > button:not(.primary)')
    if(!button)return false
    const style=getComputedStyle(button)
    if(style.display==='none'||style.visibility==='hidden')return false
    const rect=button.getBoundingClientRect()
    return rect.width>0&&rect.height>0&&button.textContent.trim()==='开启原文字幕'
  })
  assert.notEqual(await host.page.$eval(dock,el=>el.getAttribute('aria-pressed')),'true')
  assert.equal(host.page.workers().length,0)
  await host.page.$eval(start,el=>el.click())
  await host.page.waitForSelector(dock+'[aria-pressed=true]',{timeout:120000})
  assert.ok(host.page.workers().length>=1)
  await host.page.waitForFunction(()=>{
    const el=document.querySelector('[data-testid=caption-interrupted]')
    if(!el)return true
    const style=getComputedStyle(el)
    const rect=el.getBoundingClientRect()
    return style.display==='none'||style.visibility==='hidden'||rect.width===0||rect.height===0
  })
  assert.equal(await guest.page.evaluate(()=>window.__sawCaptionInterrupt),false)
  console.log('caption interrupt stays visible across signal reconnect')
}).catch(e=>{console.error(e);process.exitCode=1})
