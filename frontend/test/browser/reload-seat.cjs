const closeBrowser=require('./close-browser.cjs')
// Full loopback stack. User intent differs between refreshing, closing, and leaving.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {account,api,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
assert(process.env.FLOW_INTEGRATION_URL)
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function run(){
  const owner=await account('Reload')
  const {roomId}=await api('/meeting/create',{token:owner.token,data:{roomName:'Refresh test'}})
  const state=()=>api('/meeting/room/'+roomId,{token:owner.token})
  const panel=()=>api('/meeting/'+roomId+'/governance',{token:owner.token})
  const browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--mute-audio','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
  try{
    const {page}=await browserPage(browser,owner)
    await page.goto(new URL('/meeting/'+roomId,base).href)
    const initial=await waitJoined(page)
    const first=(await panel()).members[0].id
    const speaker='button[aria-label="扬声器静音"]'
    await page.click(speaker)
    await page.waitForSelector(speaker+'[aria-pressed=true]')
    for(let round=1;round<=3;round++){
      await page.reload()
      await wait(1200)
      console.log('reload',round,'status',(await state()).status)
      assert.equal((await state()).status,1,'reload ended the meeting')
      assert.notEqual(await waitJoined(page),initial)
      assert.equal(await page.$eval(speaker,b=>b.getAttribute('aria-pressed')),'true')
      const latest=await panel()
      assert(latest.host)
      assert.equal(latest.members.length,1)
      assert.equal(latest.members[0].id,first)
      assert.equal(await page.evaluate(()=>!!window.__sfu.audioSender?.track),false)
    }
    await wait(14000)
    assert.equal((await panel()).members[0].id,first)
    await page.close({runBeforeUnload:true})
    for(let i=0;i<50 && (await state()).status===1;i++)await wait(500)
    assert.equal((await state()).status,0)
    console.log('PASS closing the last tab ends the meeting after three safe reloads')
  }finally{await closeBrowser(browser)}
}
run().catch(e=>{console.error(e.name,e.message.slice(0,120),e.stack.split('\n').filter(x=>x.includes('reload-seat.cjs')));process.exitCode=1})
