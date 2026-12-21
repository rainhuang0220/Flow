const {lab}=require('./local.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const mic='button[aria-label="麦克风"]'

lab(async({seat})=>{
  const room='880000001'
  const events=[]
  const mark=(generation,event)=>events.push(event)
  const a=await seat(1,room)
  const b=await seat(2,room,{fault:'play',mark})
  const c=await seat(3,room,{fault:'mic',mark})
  for(const s of [a,b,c]){
    await s.enter()
    await s.connected()
  }
  await c.page.click(mic)
  await a.page.click(mic)
  await b.page.waitForFunction(()=>document.body.innerText.includes('声音被浏览器拦截'))
  assert(events.includes('blocked') && events.includes('micDenied'))
  assert.equal(await c.page.evaluate(()=>activeTracks()),0)
  console.log('playback block and mic denial classified')
  await c.page.evaluate(()=>{
    const s=window.__sfu
    const refresh=s.refreshTicket
    s.refreshTicket=async()=>{throw Error('offline')}
    window.restore=()=>{s.refreshTicket=refresh;window.dispatchEvent(new Event('online'))}
    s.ws.close()
  })
  await c.page.waitForSelector('[data-testid=conn-chip].reconnecting')
  await wait(500)
  await a.page.evaluate(()=>{
    for(let i=1;i<=5;i++)window.__sfu.sendChat({v:1,scope:'room',clientMessageId:'public-message-00'+i,text:'catchup-'+i})
    window.__sfu.sendChat({v:1,scope:'direct',recipientParticipantId:2,clientMessageId:'private-message-0001',text:'direct-only'})
  })
  await b.page.click('[data-testid=chat-btn]')
  await b.page.waitForFunction(()=>document.body.innerText.includes('catchup-5'))
  await wait(19500)
  await c.page.evaluate(()=>window.restore())
  await c.connected()
  await c.page.click('[data-testid=chat-btn]')
  await c.page.waitForSelector('.chat-text')
  assert.deepEqual(await c.page.$$eval('.chat-text',els=>els.map(el=>el.textContent)),[1,2,3,4,5].map(i=>'catchup-'+i))
  assert.equal(await c.page.evaluate(()=>activeTracks()),0)
  console.log('20s disconnection, five public messages in order, no private replay')
  const d=await seat(4,room,{fault:'answer'})
  await d.enter()
  await d.page.waitForFunction(()=>window.__sfu?.pc?.signalingState==='have-local-offer')
  assert.equal(await d.page.$('[data-testid=conn-chip].connected'),null)
  await d.page.waitForSelector('[data-testid=conn-chip].reconnecting',{timeout:18000})
  console.log('missing answer never reported as connected')
}).catch(e=>{console.error(e);process.exitCode=1})
