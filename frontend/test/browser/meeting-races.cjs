const assert=require('node:assert/strict')
const {lab}=require('../quality/local.cjs')
const mic='button[aria-label="麦克风"]'
const share='[data-testid=share-btn]'
const run=async({seat})=>{
  const room='821000001'
  const a=await seat(1,room,{prepare:true,width:320,height:568})
  const page=a.page
  const errors=[]
  page.on('pageerror',err=>{console.error(err.message);errors.push(err.name)})
  await a.enter()
  await page.waitForSelector('.mp-card')
  assert.equal(a.joins(),0)
  await page.evaluate(()=>document.documentElement.style.fontSize='200%')
  await page.click('.mp-tools button')
  await page.waitForSelector('.mp-live')
  await new Promise(resolve=>setTimeout(resolve,650))
  await page.click('.mp-tools button:nth-child(2)')
  await page.waitForSelector('.mp-replay')
  assert.equal(await page.evaluate(()=>activeTracks()),0)
  await page.click('.mp-check input')
  await page.focus('.mp-btn-primary')
  await page.keyboard.press('Enter')
  await a.connected()
  assert.equal(a.joins(),1)
  assert.equal(await page.evaluate(()=>activeTracks()),0)
  await page.click(mic)
  assert.equal(await page.evaluate(()=>activeTracks()),0)
  await page.evaluate(()=>document.documentElement.style.fontSize='')
  await page.setViewport({width:1360,height:840})
  await page.evaluate(()=>[...document.querySelectorAll('.banner-btn')].find(b=>b.textContent.includes('退出仅观看')).click())
  console.log('prep, local replay, keyboard entry and companion ok')
  for(let i=0;i<100;i++){
    await page.click(mic)
    await page.waitForSelector(mic+'[aria-pressed='+String(i%2===0)+']')
  }
  console.log('100 mic transitions')
  for(let i=0;i<30;i++){
    await page.click(share)
    await page.waitForSelector('.tile.screen video')
    await page.click(share)
    await page.waitForSelector('.tile.screen video',{hidden:true})
    assert.equal(await page.evaluate(()=>[...tracks].some(t=>t.kind==='video' && t.readyState==='live')),false)
  }
  console.log('30 share cycles')
  await page.click('[data-testid=settings-btn]')
  const mode='.settings-panel .mode-opt'
  for(let i=0;i<20;i++){
    const target=i%2===0?'主持会议':'自由讨论'
    await page.waitForSelector(mode+':not(.on):enabled')
    await page.evaluate(sel=>document.querySelector(sel+':not(.on):enabled').click(),mode)
    await page.waitForFunction(target=>document.querySelector('[data-testid=mode-chip]').innerText===target,{},target)
    assert.equal(await page.evaluate(()=>window.__sfu.localStream?.getAudioTracks().some(t=>t.enabled&&t.readyState==='live')||false),false)
  }
  console.log('20 mode transitions')
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{
    const open=navigator.mediaDevices.getDisplayMedia
    navigator.mediaDevices.getDisplayMedia=async()=>{const stream=await open();await new Promise(resolve=>window.releasePicker=resolve);return stream}
    window.oldPeer=window.__sfu.localPeerId
  })
  await page.click(share)
  await page.waitForFunction(()=>!!window.releasePicker)
  await page.evaluate(()=>window.__sfu.ws.close())
  await page.waitForFunction(()=>window.__sfu.localPeerId!==window.oldPeer)
  await a.connected()
  await page.evaluate(()=>window.releasePicker())
  await new Promise(resolve=>setTimeout(resolve,500))
  assert.equal(await page.evaluate(()=>[...tracks].some(t=>t.kind==='video' && t.readyState==='live')),false,'late picker after reconnect')
  assert.deepEqual(errors,[])
  console.log('stale capture discarded')
}
lab(run).catch(e=>{console.error(e);process.exitCode=1})
