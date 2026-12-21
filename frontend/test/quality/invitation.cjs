// Logged-out invite entry. The user agent, account and invitation are fixtures.
const assert=require('node:assert/strict')
const {lab}=require('./local.cjs')
lab(async({origin,browser})=>{
  const context=await browser.createBrowserContext()
  try{
    const page=await context.newPage()
    page.setDefaultTimeout(60000)
    await page.setViewport({width:375,height:812})
    await page.setUserAgent((await browser.userAgent())+' MicroMessenger/8.0')
    const room='/meeting/826001234'
    const card={inviterUsername:'Teacher',inviteeUsername:'Student',roomName:'答辩',
      scheduledAt:Date.now()+3600000,enterable:true,joinPath:room}
    const calls=[]
    await page.setRequestInterception(true)
    page.on('request',req=>{
      const url=new URL(req.url())
      if(url.origin!==origin || !url.pathname.startsWith('/api/'))return req.continue()
      const path=url.pathname.slice(4)
      calls.push(path)
      const data={
        '/config/public':{registration:'closed'},
        '/auth/login':{userId:3,username:'Student',displayName:'Student',role:'USER',token:'fixture'},
        '/invitations/41':{...card,enterable:false},
        '/invitations/42':card,
        '/invitations/42/accept':card,
        ['/meeting/room/826001234']:{roomId:'826001234',roomName:card.roomName,status:2,scheduledAt:card.scheduledAt}
      }[path]??[]
      return req.respond({contentType:'application/json',body:JSON.stringify({code:200,data})})
    })
    await page.goto(origin+'/invite/41')
    await page.waitForFunction(()=>document.body.innerText.includes('注册已关闭'))
    const login=new URL(page.url())
    assert.equal(login.pathname,'/login')
    assert.equal(login.searchParams.get('redirect'),'/invite/41')
    assert.equal(await page.$('.switch-link'),null)
    assert.equal(calls.includes('/invitations/41'),false)
    assert.match(await page.evaluate(()=>document.body.innerText),/系统浏览器/)
    await page.type('[autocomplete=username]','Student')
    await page.type('[autocomplete=current-password]','fixture-password')
    await page.click('button[type=submit]')
    await page.waitForFunction(()=>document.body.innerText.includes('邀请已失效'))
    assert.equal(new URL(page.url()).pathname,'/invite/41')
    assert.equal(await page.$('.invitation button'),null)
    await page.goto(origin+'/invite/42')
    await page.waitForSelector('.invitation button')
    const text=await page.evaluate(()=>document.body.innerText)
    for(const label of ['Teacher','答辩','开始时间','受邀账号','系统浏览器'])assert(text.includes(label),label)
    await page.click('.invitation button')
    await page.waitForFunction(path=>location.pathname===path && location.search==='?prepare=1',{},room)
    assert.deepEqual(calls.filter(p=>p.endsWith('/accept')),['/invitations/42/accept'])
    assert.equal(calls.includes('/meeting/join'),false)
    console.log('PASS closed registration, webview hint, invite return, expired invitation and preparation')
  }finally{await context.close()}
}).catch(e=>{console.error(e);process.exitCode=1})
