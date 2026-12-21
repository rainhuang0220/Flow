// Exercise the local mixer and paired scoring without recording human voices.
const assert=require('node:assert/strict')
const puppeteer=require('../e2e/node_modules/puppeteer-core')
const {pathToFileURL}=require('node:url')
const path=require('node:path')
async function run(){
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--mute-audio']})
  try{
    const page=await browser.newPage()
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('request',r=>{if(r.url().startsWith('http'))errors.push('network')})
    await page.goto(pathToFileURL(path.resolve(__dirname,'../../../tools/audio-lab/listening.html')).href)
    await page.evaluate(()=>{
      const wav=new Uint8Array(44+8000)
      const view=new DataView(wav.buffer)
      const tag=(o,s)=>wav.set(new TextEncoder().encode(s),o)
      tag(0,'RIFF');view.setUint32(4,wav.length-8,true);tag(8,'WAVEfmt ')
      for(const [o,n] of [[16,16],[24,8000],[28,16000],[40,8000]])view.setUint32(o,n,true)
      for(const [o,n] of [[20,1],[22,1],[32,2],[34,16]])view.setUint16(o,n,true)
      tag(36,'data')
      for(let i=0;i<4000;i++)view.setInt16(44+2*i,Math.sin(i*.3)*800,true)
      for(const id of ['spA','spB','clips']){
        const dt=new DataTransfer()
        for(let i=0;i<(id==='clips'?3:1);i++)dt.items.add(new File([wav],'private'+i+'.wav',{type:'audio/wav'}))
        const input=document.getElementById(id)
        input.files=dt.files
        input.dispatchEvent(new Event('change'))
      }
    })
    await page.click('#btnMix')
    await page.waitForSelector('#btnSaveMix:enabled')
    await page.waitForSelector('#clipTags select')
    for(let i=0;i<3;i++){
      await page.select('#curL',String(i))
      await page.click('#btnBlind')
      for(let j=0;j<3;j++){
        await page.click('#btnPlayClip')
        await page.$eval('#kw',el=>el.value=49)
        await page.click('#btnScore')
      }
      const result=JSON.parse(await page.$eval('#out',el=>el.textContent))
      assert.equal(result.groups[0].pass,i===2?true:null)
      assert.equal(result.groups[0].n,i+1)
      assert(!JSON.stringify(result).includes('private'))
      assert.equal(result.trials.length,3*(i+1))
    }
    assert.deepEqual(errors,[])
    console.log('local WAV, blind ordering, paired scores and anonymized output ok')
  }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
