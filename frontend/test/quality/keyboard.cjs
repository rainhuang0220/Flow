const {lab}=require('./local.cjs')
const assert=require('node:assert/strict')

const mic='button[aria-label="麦克风"]'
const chat='button[aria-label="聊天"]'
const leave='button.leave-btn:not(.danger)'
const book='.book > textarea'
const join='.mp-btn-primary:not([disabled])'

lab(async({seat})=>{
  const s=await seat(1,'826000003',{prepare:true,width:1360,height:840})
  const {page}=s
  page.setDefaultTimeout(20000)
  await s.enter()
  await page.waitForSelector('.mp-card')
  await page.waitForSelector(join)

  async function tabTo(selector) {
    for(let step=0;step<40;step++){
      if(await page.evaluate(sel=>document.activeElement.matches(sel),selector))return
      await page.keyboard.press('Tab')
    }
    assert.fail('Tab could not reach '+selector)
  }
  await tabTo(join)
  await page.keyboard.press('Enter')
  await s.connected()
  assert.equal(s.joins(),1)
  assert.equal(await page.evaluate(()=>activeTracks()),0)

  await page.waitForSelector(mic)
  await page.waitForSelector(chat)
  await page.waitForSelector(leave)
  await page.waitForFunction(()=>{
    const active=document.activeElement
    return active===document.body || active===document.documentElement
  })

  const initial=await page.$eval(mic,el=>el.getAttribute('aria-pressed'))
  assert.notEqual(initial,'true')
  const seen={mic:false,chat:false,leave:false}
  for(let step=0;step<90 && !(seen.mic&&seen.chat&&seen.leave);step++){
    await page.keyboard.press('Tab')
    const snap=await page.evaluate(sel=>{
      const active=document.activeElement
      const micBtn=[...document.querySelectorAll(sel.mic)].find(el=>el.getClientRects().length)
      return {
        mic:!!active?.matches?.(sel.mic),
        chat:!!active?.matches?.(sel.chat),
        leave:!!active?.matches?.(sel.leave),
        pressed:micBtn?.getAttribute('aria-pressed')??null,
        book:!!document.querySelector('.note-dock.on') || !!active?.matches?.(sel.book),
        tracks:activeTracks(),
      }
    },{mic,chat,leave,book})
    if(snap.mic) seen.mic=true
    if(snap.chat) seen.chat=true
    if(snap.leave) seen.leave=true
    assert.equal(snap.book,false)
    assert.equal(snap.pressed,initial)
    assert.equal(snap.tracks,0)
  }
  assert.deepEqual(seen,{mic:true,chat:true,leave:true})

  await page.keyboard.down('Alt')
  try{
    await page.keyboard.press('n')
  }finally{
    await page.keyboard.up('Alt')
  }
  await page.waitForFunction(sel=>{
    const area=document.querySelector(sel)
    return !!document.querySelector('.note-dock.on')
      && !!area
      && area.getClientRects().length>0
      && document.activeElement===area
  },{},book)
  assert.equal(await page.$eval(mic,el=>el.getAttribute('aria-pressed')),initial)
  assert.equal(await page.evaluate(()=>activeTracks()),0)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.drawer.open',{hidden:true})
  for(const button of [mic,'[data-testid=share-btn]']){
    await tabTo(button)
    for(const on of [true,false]){
      await page.keyboard.press('Space')
      await page.waitForSelector(button+'[aria-pressed='+on+']')
    }
  }
  await tabTo(chat)
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid=chat-draft]',{visible:true})
  await tabTo('[data-testid=chat-draft]')
  await page.keyboard.sendCharacter('测试草稿')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.drawer.open',{hidden:true})
  assert(await page.evaluate(sel=>document.activeElement.matches(sel),chat))
  await tabTo(leave)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.fb-actions .primary:focus')
  await page.keyboard.press('Enter')
  await page.waitForFunction(()=>location.pathname==='/')
  assert.equal(await page.evaluate(()=>activeTracks()),0)
  console.log('PASS keyboard-only preparation, Alt+N, mic, share, chat and leave')
}).catch(e=>{console.error(e);process.exitCode=1})
