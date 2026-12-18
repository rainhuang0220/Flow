const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { mkdirSync } = require('node:fs')
const puppeteer = require('../e2e/node_modules/puppeteer-core')
const port = 5191, base = 'http://127.0.0.1:' + port, dir = '/tmp/flow-compact-friends-shots'
const delay = ms => new Promise(r => setTimeout(r, ms))
mkdirSync(dir, {recursive:true})
async function main() {
  const vite = spawn('npx',['vite','--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:__dirname+'/../..',stdio:'ignore',detached:true})
  let browser
  try {
    let ready=false
    for(let i=0;i<80;i++){try{ready=(await fetch(base)).ok}catch{} if(ready)break; await delay(150)}
    assert(ready)
    browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']})
    const page=await browser.newPage()
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
    await page.evaluateOnNewDocument(()=>{localStorage.setItem('token','fixture');localStorage.setItem('username','rain');localStorage.setItem('role','USER')})
    let people=[], inbound=[], messages=[]
    const person=i=>({friendshipId:i+1,displayName:['Aurora','Alex','周宁','Kevin','陈夏','Chris'][i%6]+' '+(i+1),username:'user'+i,status:'ACCEPTED'})
    await page.setRequestInterception(true)
    page.on('request',req=>{
      const u=new URL(req.url()), p=u.pathname
      let data={}
      if(p==='/sfu/health') return req.respond({contentType:'application/json',body:'{"rooms":0,"peers":0}'})
      if(!p.startsWith('/api/')) return req.continue()
      if(p==='/api/meeting/mine')data={items:[],total:0}
      if(p==='/api/friends')data={items:people}
      if(p==='/api/friends/messages/unread')data=people.length?[{friendshipId:1,count:2}]:[]
      if(p==='/api/friends/requests')data={items:u.searchParams.get('box')==='inbound'?inbound:[]}
      if(p==='/api/friends/1/messages'){
        if(req.method()==='POST') { const body=JSON.parse(req.postData()); messages.push({id:messages.length+1,self:true,text:body.text,at:'2026-12-09T20:00:00'});data=messages.at(-1) }
        else data={items:messages.filter(m=>m.id>Number(u.searchParams.get('after')||0)),hasMore:false}
      }
      if(p==='/api/friends/lookup')data={...person(99),status:'NONE',displayName:'Alex',username:'alex'}
      return req.respond({contentType:'application/json',body:JSON.stringify({code:200,data})})
    })
    const open=async()=>{await page.goto(base);await page.waitForSelector('[data-testid=open-friends]');await page.click('[data-testid=open-friends]');await page.waitForSelector('[data-testid=friends-page] .panel');await delay(180)}
    const metrics=()=>page.evaluate(()=>{const p=document.querySelector('[data-testid=friends-page] .panel'),r=p.getBoundingClientRect(),a=document.querySelector('[data-testid=open-friends]').getBoundingClientRect(),body=p.querySelector('.body');return {width:r.width,height:r.height,x:r.x,y:r.y,bottom:r.bottom,right:r.right,anchorBottom:a.bottom,anchorRight:a.right,scroll:body?.scrollHeight>body?.clientHeight,overflow:document.documentElement.scrollWidth>innerWidth,focus:document.activeElement?.getAttribute('data-testid')}})
    for(const [w,h] of [[1440,900],[1280,720],[1024,768],[768,900],[390,844],[320,568]]){
      await page.setViewport({width:w,height:h})
      people=[];inbound=[]
      await open();await page.waitForSelector('[data-testid=friends-empty]')
      let m=await metrics();console.log('empty',w,h,m);assert(!m.overflow);assert(m.height<300);assert(m.right<=w+1);assert(m.bottom<=h+1);if(w>900){assert(m.width<=362);assert(m.y>=m.anchorBottom);assert(Math.abs(m.right-m.anchorRight)<=20)}
      await page.screenshot({path:dir+'/'+w+'-empty.png'})
      await page.click('[data-testid=friends-add]');await page.waitForSelector('[data-testid=lookup-username]');await page.type('[data-testid=lookup-username]','alex');await page.click('[data-testid=lookup-submit]');await page.waitForSelector('[data-testid=lookup-result]');await page.screenshot({path:dir+'/'+w+'-add.png'})
      await page.keyboard.press('Escape');await page.waitForSelector('[data-testid=friends-search]');await page.keyboard.press('Escape');await page.waitForSelector('[data-testid=friends-page]',{hidden:true})
      people=Array.from({length:20},(_,i)=>person(i));inbound=[{...person(22),status:'PENDING'}]
      await open();await page.waitForSelector('[data-testid=friend-row]');m=await metrics();console.log('list',w,h,m);assert(m.scroll);assert(m.bottom<=h+1);assert(!m.overflow)
      await page.waitForSelector('[data-testid=friend-unread-dot]')
      assert(await page.$eval('[data-testid=friend-unread-dot]', e=>!!e.closest('[data-testid=friend-chat]')))
      assert.equal(await page.$eval('[data-testid=friend-row] .name', e=>getComputedStyle(e).backgroundColor),'rgba(0, 0, 0, 0)')
      assert(!await page.$eval('[data-testid=friends-start-meeting]',e=>!!e.closest('footer')))
      await page.screenshot({path:dir+'/'+w+'-list.png'})
      if(w===1440 || w===390){
        messages=[{id:1,self:false,text:'今晚开会吗？',at:'2026-12-09T20:00:00'}]
        await page.click('[data-testid=friend-chat]')
        await page.waitForFunction(()=>document.querySelector('[data-testid=friend-conversation]')?.innerText.includes('今晚开会吗'))
        await page.type('[data-testid=friend-chat-draft]','可以')
        await page.click('[data-testid=friend-chat-send]')
        await page.waitForFunction(()=>document.querySelector('[data-testid=friend-conversation]')?.innerText.includes('可以'))
        await page.screenshot({path:dir+'/'+w+'-conversation.png'})
        await page.click('[data-testid=friends-back]')
        await page.click('[data-testid=friends-start-meeting]')
        const bulk = '[data-testid=invite-select-all]'
        await page.click(bulk)
        assert.equal((await page.$$('.pick-row input:checked')).length,19)
        assert.equal((await page.$$('.pick-row input:disabled')).length,1)
        assert.equal(await page.$eval(bulk,button=>button.innerText),'取消全选')
        await page.click(bulk)
        assert.equal(await page.$('.pick-row input:checked'),null)
        await page.click('.pick-row input')
        await delay(80)
        await page.click('.list li:nth-child(2) .pick-row input')
        await page.screenshot({path:dir+'/'+w+'-select.png'})
        await page.click('.friend-footer button')
        await page.waitForSelector('[aria-label="创建会议"]',{visible:true})
        assert.match(await page.$eval('[aria-label="创建会议"]',el=>el.innerText),/将邀请 2 位好友/)
        await page.keyboard.press('Escape')
        await open()
      }
      await page.click('[data-testid=friends-requests]');await page.waitForSelector('[data-testid=request-accept]');await page.screenshot({path:dir+'/'+w+'-requests.png'})
    }
    await page.setViewport({width:1440,height:900,deviceScaleFactor:2})
    people=[{...person(0),displayName:'admin',username:'admin'},{...person(1),displayName:'hzy',username:'hzy'}];inbound=[]
    await open();await page.waitForSelector('[data-testid=friend-unread-dot]')
    await (await page.$('[data-testid=friends-page] .panel')).screenshot({path:'/tmp/flow-polish-friends.png'})
    console.log('PASS compact friends layout and keyboard')
  }finally{await browser?.close();try{process.kill(-vite.pid,'SIGTERM')}catch{}}
}
main().catch(e=>{console.error(e);process.exit(1)})
