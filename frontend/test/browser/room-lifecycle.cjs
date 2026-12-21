const closeBrowser=require('./close-browser.cjs')
// Disposable loopback stack with guest passes enabled, device pairing disabled.
// Exercises real wall-clock expiry, SFU absence and scheduled reconciliation.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {api,account,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
assert(process.env.FLOW_INTEGRATION_URL)
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function run(){
  const [teacher,a,b]=await Promise.all(['Teacher','StudentA','StudentB'].map(account))
  const create=data=>api('/meeting/create',{token:teacher.token,data})
  const join=(user,roomId)=>api('/meeting/join',{token:user.token,data:{roomId}})
  const leave=(user,p)=>api('/meeting/leave',{token:user.token,data:{participantId:p.participantId}})
  async function history(roomId){
    const result=await api('/meeting/mine',{token:teacher.token})
    assert(result.items.some(item=>item.roomId===roomId && item.status===0 && item.host))
  }
  if(process.argv.includes('--history-only')){
    const {roomId}=await create({roomName:'Closed room'})
    const seat=await join(teacher,roomId)
    assert(!seat.deviceVersion)
    await leave(teacher,seat)
    await history(roomId)
    console.log('PASS basic host join, leave and closed history with device mode disabled')
    return
  }
  const scheduled=await create({roomName:'Office hours',scheduledAt:Date.now()+4500})
  const status=async()=> (await api('/meeting/room/'+scheduled.roomId,{token:teacher.token})).status
  await wait(5500)
  const early=await join(a,scheduled.roomId)
  assert(!early.deviceVersion)
  await leave(a,early)
  const start=performance.now()
  assert.equal(await status(),1)
  const {roomId}=await create({roomName:'Two groups',waitingRoom:true})
  const path='/meeting/'+roomId
  const panel=()=>api(path+'/governance',{token:teacher.token})
  const act=(action,target,enabled)=>api(path+'/governance',{token:teacher.token,data:{action,target,enabled}})
  const browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio']})
  try{
    const {page}=await browserPage(browser,teacher)
    page.setDefaultTimeout(90000)
    await page.goto(new URL(path,base).href)
    await waitJoined(page)
    const host={participantId:(await panel()).members[0].id}
    await act('guests',null,true)
    const pass=await api(path+'/guest-pass',{token:teacher.token,post:true})
    const issued=performance.now()
    const redeem=async (room,pass)=>fetch(new URL('/api/guest/redeem',base),{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({room,pass,name:'Guest'})
    })
    const second=await api(path+'/guest-pass',{token:teacher.token,post:true})
    assert.equal((await redeem(scheduled.roomId,second)).status,403)
    const claims=await Promise.all([redeem(roomId,second),redeem(roomId,second)])
    assert.deepEqual(claims.map(r=>r.status).sort(),[200,403])
    console.log('PASS wrong room and simultaneous guest link redemption')
    for(const student of [a,b]){
      await assert.rejects(join(student,roomId),/428/)
      await assert.rejects(join(student,roomId),/428/)
      const pending=await panel()
      assert.equal(pending.requests.length,1)
      assert.equal(pending.members.length,1)
      await act('approve',student.userId)
      const seat=await join(student,roomId)
      assert(!seat.deviceVersion)
      assert.equal((await panel()).members.length,2)
      await act('ban',seat.participantId)
      await assert.rejects(join(student,roomId),/403/)
      assert.equal((await panel()).members.length,1)
    }
    await act('lock',null,true)
    await act('lock',null,false)
    console.log('PASS two lobby groups, duplicate application, ban and re-entry, single-device fallback')
    let ended=false
    for(let minute=1;minute<=14;minute++){
      await wait(Math.max(0,start+minute*60000-performance.now()))
      const state=await status()
      console.log(JSON.stringify({minute,state,elapsedMs:Math.round(performance.now()-start)}))
      if(minute<=10)assert.equal(state,1)
      if(state===0){ended=true;break}
    }
    assert(ended,'scheduled room not reclaimed')
    await wait(Math.max(0,issued+905000-performance.now()))
    assert.equal((await redeem(roomId,pass)).status,403)
    assert.equal((await panel()).guestEnabled,true)
    await leave(teacher,host)
    await history(roomId)
    console.log('PASS real empty grace, real 15 minute expiry and meeting history')
  }finally{await closeBrowser(browser)}
}
run().catch(e=>{console.error(e.name,e.message.slice(0,135),e.stack.split('\n').filter(x=>x.includes('room-lifecycle.cjs')));process.exitCode=1})
