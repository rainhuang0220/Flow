// Exceed the real SFU public replay capacity while keeping both senders
// under their normal rate limits. No server clock or cache size overrides.
const {lab}=require('./local.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const open='[data-testid=chat-btn]'
const gap='[data-testid=chat-gap]'
const text='.chat-log .chat-text'
async function batch(sender,reader,start){
  await sender.page.evaluate(start=>{
    for(let i=start;i<start+17;i++)window.__sfu.sendChat({
      v:1,scope:'room',clientMessageId:'room-window-'+i,text:'msg-'+i
    })
  },start)
  await reader.page.waitForFunction((selector,last)=>[...document.querySelectorAll(selector)]
    .some(el=>el.textContent===last),{},text,'msg-'+(start+16))
}

lab(async({seat})=>{
  const users=[]
  for(const id of [1,2,3]){
    const s=await seat(id,'871004001')
    await s.enter()
    await s.connected()
    users.push(s)
  }
  const [a,b,c]=users
  for(const s of [a,b])await s.page.click(open)
  await c.page.evaluate(()=>{
    const s=window.__sfu, refresh=s.refreshTicket
    s.refreshTicket=async()=>{throw Error('offline')}
    window.restore=()=>{s.refreshTicket=refresh;window.dispatchEvent(new Event('online'))}
    s.ws.close()
  })
  await c.page.waitForSelector('[data-testid=conn-chip].reconnecting')
  await wait(600)
  await batch(a,b,1)
  await batch(b,a,18)
  await wait(10500)
  await batch(a,b,35)
  await batch(b,a,52)
  await a.page.evaluate(()=>window.__sfu.sendChat({v:1,scope:'direct',recipientParticipantId:2,
    clientMessageId:'private-window-1',text:'private'}))
  await wait(300)
  await c.page.evaluate(()=>window.restore())
  await c.connected()
  await wait(3200)
  await c.page.click(open)
  await c.page.waitForSelector(text)
  const expected=Array.from({length:64},(_,i)=>'msg-'+(i+5))
  const actual=await c.page.$$eval(text,els=>els.map(el=>el.textContent))
  assert.deepEqual(actual,expected)
  assert.equal(await c.page.$$(gap).then(els=>els.length),1)
  assert.match(await c.page.$eval(gap,e=>e.innerText),/\d\d:\d\d:\d\d – \d\d:\d\d:\d\d/)
  await c.page.keyboard.press('Escape')
  await c.page.waitForSelector('.drawer.open',{hidden:true})
  await c.page.click(open)
  await c.page.waitForSelector(gap,{visible:true})
  assert.equal(await a.page.$(gap),null)
  console.log('PASS 68 public messages, last 64 in order, local time range retained, no private replay')
}).catch(e=>{console.error(e.name,e.message.slice(0,90));process.exitCode=1})
