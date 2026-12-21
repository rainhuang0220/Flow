const closeBrowser=require('./close-browser.cjs')
// The actual two-minute host grace and the scheduled scan run without time travel.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {account,api,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
assert(process.env.FLOW_INTEGRATION_URL)
const wait=ms=>new Promise(r=>setTimeout(r,ms))

async function run(){
  const [owner,deputy,reader]=await Promise.all(['Owner','Deputy','Reader'].map(account))
  const {roomId}=await api('/meeting/create',{token:owner.token,data:{roomName:'Host outage'}})
  const path='/meeting/'+roomId
  const panel=user=>api(path+'/governance',{token:user.token})
  const act=(user,action,target)=>api(path+'/governance',{token:user.token,data:{action,target,enabled:true}})
  const browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio']})
  try{
    async function enter(user){
      const {page}=await browserPage(browser,user)
      await page.goto(new URL(path,base).href)
      await waitJoined(page)
      return page
    }
    const a=await enter(owner),b=await enter(deputy),c=await enter(reader)
    const {members}=await panel(owner)
    const ids=ms=>ms.map(m=>m.id).sort()
    await act(owner,'cohost',members.find(m=>m.userId===deputy.userId).id)
    assert((await panel(deputy)).moderator)
    await assert.rejects(act(deputy,'lock'),/403/)
    const start=performance.now()
    await Promise.all([a,b].map(page=>page.evaluate(()=>{
      const s=window.__sfu
      s.refreshTicket=async()=>{throw Error('offline')}
      s.pc.close()
      s.ws.close()
    })))
    await wait(110000)
    assert((await panel(owner)).host)
    assert(!(await panel(reader)).host)
    while(performance.now()-start<170000 && !(await panel(reader)).host)await wait(2000)
    const ms=Math.round(performance.now()-start)
    assert(ms>=120000 && (await panel(reader)).host)
    assert.equal((await panel(reader)).cohostPid??null,null)
    await c.waitForSelector('.leave-btn.danger')
    await Promise.all([a,b].map(async page=>{
      await page.reload()
      await waitJoined(page)
    }))
    const roles=await Promise.all([owner,deputy,reader].map(panel))
    assert.deepEqual(roles.map(r=>r.host),[false,false,true])
    assert.deepEqual(ids(roles[2].members),ids(members))
    await assert.rejects(act(owner,'lock'),/403/)
    await act(reader,'lock')
    console.log(JSON.stringify({ms,hosts:1,seats:3,recovered:2}))
  }finally{await closeBrowser(browser)}
}
run().catch(e=>{console.error(e.name,e.message.slice(0,140),e.stack.split('\n').filter(x=>x.includes('host-outage.cjs')));process.exitCode=1})
