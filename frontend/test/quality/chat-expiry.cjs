const {lab}=require('./local.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))

lab(async({seat})=>{
  const room='880000065'
  const a=await seat(1,room)
  const b=await seat(2,room)
  const c=await seat(3,room)
  for(const s of [a,b,c]){
    await s.enter()
    await s.connected()
  }
  // B's chat stays shut through the toast so the gap banner has to outlive it.
  await c.page.click('[data-testid=chat-btn]')

  const armed=await b.page.evaluate(()=>{
    const s=window.__sfu
    const refresh=s.refreshTicket
    window.__retryAt=[]
    s.refreshTicket=async()=>{
      window.__retryAt.push(Date.now())
      throw Error('offline')
    }
    window.restore=()=>{s.refreshTicket=refresh}
    window.__dropAt=Date.now()
    s.ws.close()
    return {attempts:window.__retryAt.length,drop:window.__dropAt}
  })
  assert.equal(armed.attempts,0)
  await b.page.waitForSelector('[data-testid=conn-chip].reconnecting',{timeout:10000})
  // Socket close marks the absence; hold so the early public rows enter history.
  await wait(500)

  await a.page.evaluate(()=>{
    const send=(clientMessageId,text,scope,recipientParticipantId)=>{
      const msg={v:1,scope,clientMessageId,text}
      if(recipientParticipantId) msg.recipientParticipantId=recipientParticipantId
      window.__sfu.sendChat(msg)
    }
    send('a05-public-old-1','a05-old-1','room')
    send('a05-public-old-2','a05-old-2','room')
    send('a05-public-old-3','a05-old-3','room')
    send('a05-direct-b','a05-direct-b','direct',2)
    send('a05-direct-c','a05-direct-c','direct',3)
  })
  const sentEarlyAt=Date.now()

  await c.page.waitForFunction(()=>{
    const t=document.body.innerText
    return t.includes('a05-old-1')&&t.includes('a05-old-2')&&t.includes('a05-old-3')
  },{timeout:10000})
  await b.page.waitForFunction(()=>window.__retryAt.length>=1,{timeout:20000})
  const delta=await b.page.evaluate(()=>window.__retryAt[0]-window.__dropAt)
  assert.ok(delta>=500,'first retry wait '+delta)

  await b.page.waitForSelector('.failed-actions .btn-primary',{visible:true,timeout:60000})
  assert.equal(await b.page.$('[data-testid=conn-chip].connected'),null)

  // 65s outage, and long enough that the early public rows pass the one-minute bound.
  const target=Math.max(armed.drop+65000,sentEarlyAt+63000)
  const remain=target-Date.now()
  if(remain>0) await wait(remain)

  const stillDown=await b.page.evaluate(()=>({
    connected:!!document.querySelector('[data-testid=conn-chip].connected'),
    manual:[...document.querySelectorAll('button')].some(el=>(el.textContent||'').includes('重新连接')),
  }))
  assert.equal(stillDown.connected,false)
  assert.equal(stillDown.manual,true)

  await a.page.evaluate(()=>{
    window.__sfu.sendChat({v:1,scope:'room',clientMessageId:'a05-public-new-1',text:'a05-new-1'})
    window.__sfu.sendChat({v:1,scope:'room',clientMessageId:'a05-public-new-2',text:'a05-new-2'})
    window.__sfu.sendChat({v:1,scope:'direct',recipientParticipantId:2,clientMessageId:'a05-direct-late',text:'a05-direct-late'})
  })
  await c.page.waitForFunction(()=>{
    const t=document.body.innerText
    return t.includes('a05-new-1')&&t.includes('a05-new-2')
  },{timeout:10000})

  await b.page.evaluate(()=>window.restore())
  await b.page.click('.failed-actions .btn-primary')
  await b.connected()
  await wait(3200)
  await b.page.click('[data-testid=chat-btn]')
  await b.page.waitForSelector('[data-testid=chat-gap]',{visible:true})
  const {clocks,messages,attempts}=await b.page.evaluate(()=>({
    clocks:[...document.querySelectorAll('[data-testid=chat-gap] span')].map(el=>el.textContent),
    messages:[...document.querySelectorAll('.chat-text')].map(el=>el.textContent),
    attempts:window.__retryAt.length,
  }))
  assert.equal(attempts,5)
  assert.equal(clocks.length,1)
  const match=clocks[0].match(/^(\d\d):(\d\d):(\d\d) – (\d\d):(\d\d):(\d\d)$/)
  assert(match)
  const [h,m,s,h2,m2,s2]=match.slice(1).map(Number)
  const duration=((h2-h)*3600+(m2-m)*60+s2-s+86400)%86400
  assert(duration>=64 && duration<120,'gap spans the original interruption')
  assert.deepEqual(messages,['a05-new-1','a05-new-2'])
  console.log('PASS manual reconnect after 65 seconds, expired and private excluded, recent public retained', {delta,duration})
}).catch(e=>{console.error(e);process.exitCode=1})
