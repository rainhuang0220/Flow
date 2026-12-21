const closeBrowser=require('./close-browser.cjs')
// Local Vite full-stack test. Inspect archive counts and ownership only.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {account,api,base,browserPage,waitJoined}=require('./meeting-integration.cjs')
assert(process.env.FLOW_INTEGRATION_URL)
async function run(){
  const [owner,next]=await Promise.all(['Recorder','Successor'].map(account))
  const {roomId}=await api('/meeting/create',{token:owner.token,data:{roomName:'Archive test'}})
  const path='/meeting/'+roomId
  const browser=await puppeteer.launch({timeout:90000,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--mute-audio','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']})
  try{
    const {page:a}=await browserPage(browser,owner)
    const {page:b}=await browserPage(browser,next)
    for(const p of [a,b]){
      await p.goto(new URL(path,base).href)
      await waitJoined(p)
      await p.evaluate(async()=>{
        const {getTranscripts,temporary}=await import('/src/captions/archive.js')
        window.archiveStatus=async id=>(await getTranscripts(id)).map(doc=>({
          complete:!!doc.complete,temporary:temporary(doc.key)
        }))
      })
    }
    await a.click('.record-action')
    await a.waitForSelector('.record-action.recording')
    await b.waitForSelector('.agree')
    await b.click('.agree')
    await b.waitForSelector('.note-permission')
    await a.waitForFunction(async id=>(await window.archiveStatus(id)).length===1,{},owner.userId)
    const {members}=await api(path+'/governance',{token:owner.token})
    const target=members.find(m=>m.userId===next.userId).id
    await api(path+'/governance',{token:owner.token,data:{action:'transfer',target}})
    await b.waitForSelector('.record-action:not(.recording)')
    await b.waitForSelector('.note-permission',{hidden:true})
    await a.waitForSelector('.record-action',{hidden:true})
    await a.waitForFunction(async id=>(await window.archiveStatus(id))[0]?.complete,{},owner.userId)
    // Query both accounts on the original device, too. A separate browser
    // context alone would not exercise same-device account filtering.
    const archive=(p,id)=>p.evaluate(uid=>window.archiveStatus(uid),id)
    assert.deepEqual(await archive(a,owner.userId),[{complete:true,temporary:false}])
    assert.deepEqual(await archive(a,next.userId),[])
    assert.deepEqual(await archive(b,next.userId),[])
    assert.equal(await a.evaluate(()=>document.querySelectorAll('.notes-status').length),0)
    console.log('PASS host recording stopped, consent ended and archive stayed with original account')
  }finally{await closeBrowser(browser)}
}
run().catch(e=>{console.error(e.name,e.message.slice(0,120),e.stack.split('\n').filter(x=>x.includes('transcript-handoff.cjs')));process.exitCode=1})
