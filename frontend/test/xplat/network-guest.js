// Opt-in cross-network test. Never pass a real account, room or pairing code to CI.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { chromium } = require('playwright-core')
const origin = 'https://flow.plainlist.space'
const file = name => path.join(process.env.RUNNER_TEMP, name)
const write = (name, buffer) => fs.writeFileSync(file(name), buffer, {mode: 0o600, flag: 'wx'})
let phase = 'initialize'
async function api(endpoint, account, data) {
  const result = await fetch(origin + '/api/' + endpoint, {
    method: data ? 'POST' : 'GET',
    signal: AbortSignal.timeout(12000), redirect: 'error',
    headers: {'Content-Type':'application/json', ...(account && {Authorization: 'Bearer ' + account.token})},
    body: data && JSON.stringify(data)
  })
  if (!result.ok) throw Error('HTTP ' + result.status)
  const response = await result.json()
  if (response.code !== 200) throw Error('API ' + response.code)
  return response.data
}
async function until(label, test, timeout = 60000) {
  phase = label
  const end = Date.now() + timeout
  do {
    const result = await test()
    if (result) return result
    await delay(800)
  } while (Date.now() < end)
  throw Error('timeout')
}
async function createAccount() {
  const login = {username:'xn'+crypto.randomBytes(7).toString('hex'), password:'F1!'+crypto.randomBytes(16).toString('hex')}
  await api('auth/register', null, {...login,displayName:'Flow 测试'})
  return {login, user: await api('auth/login', null, login)}
}
async function prepare() {
  const key = crypto.createPublicKey({key:Buffer.from(process.env.HOST_KEY,'base64'),type:'spki',format:'der'})
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 3072) throw Error()
  phase = 'register test users'
  const {login, user: host} = await createAccount()
  const {user: guest} = await createAccount()
  const password = crypto.randomBytes(12).toString('hex')
  phase = 'create'
  const {roomId} = await api('meeting/create',host,{roomName:'Flow network test',mode:'hosted',maxParticipants:2,password})
  write('room.json', JSON.stringify({host, guest, password, roomId}))
  const ticket = {login, roomId, guestId:guest.userId, run:process.env.GITHUB_RUN_ID}
  write('invite.enc',crypto.publicEncrypt({key,oaepHash:'sha256'}, Buffer.from(JSON.stringify(ticket))))
}
async function join({roomId,host,guest,password}) {
  const people = () => api('meeting/participants/' + roomId,host)
  await until('wait for host',async () => (await people()).some(p=>p.state==='CONNECTED' && p.userId===host.userId),180000)
  phase = 'open Chrome'
  const browser = await chromium.launch({channel:'chrome',args:['--mute-audio','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']})
  try {
    const page = await browser.newPage({serviceWorkers:'block'})
    page.setDefaultTimeout(45000)
    await page.addInitScript(({origin,guest,audio}) => {
      if (location.origin !== origin) return
      for (const key of ['token','userId','username','displayName','role']) localStorage.setItem(key,guest[key])
      Object.defineProperty(navigator,'mediaDevices',{value:{
        enumerateDevices: async()=>[],
        async getUserMedia() {
          const ctx = new AudioContext()
          await ctx.resume()
          const out = ctx.createMediaStreamDestination()
          const player = ctx.createBufferSource()
          player.buffer = await ctx.decodeAudioData(Uint8Array.from(atob(audio),c=>c.charCodeAt(0)).buffer)
          player.connect(out)
          player.start(ctx.currentTime+1.5)
          return out.stream
        }
      }})
    },{origin,guest,audio:fs.readFileSync(file('guest.wav')).toString('base64')})
    phase = 'join'
    await page.goto(origin + '/meeting/' + roomId,{waitUntil:'domcontentloaded'})
    await page.locator('.gate input').fill(password)
    await page.locator('.gate button[type=submit]').click()
    phase = 'ICE'
    await page.waitForFunction(()=>window.__sfu?.pc?.connectionState==='connected')
    console.log('Connected',browser.version())
    const button = name=>page.getByRole('button',{name,exact:true}).first()
    async function consent() {
      phase = 'consent'
      const agree = button('同意转写和翻译')
      await agree.waitFor()
      const ids = (await people()).filter(p=>p.state==='CONNECTED').map(p=>p.userId)
      if (ids.length!==2 || !ids.includes(host.userId) || !ids.includes(guest.userId)) throw Error()
      await agree.click()
      await button('撤回同意').waitFor()
    }
    await consent()
    const inbound = () => page.evaluate(async()=>{
      const pc = window.__sfu?.pc
      if(!pc) return []
      return [...(await pc.getStats()).values()].filter(r=>r.type==='inbound-rtp'&&r.kind==='audio')
        .map(r=>({ssrc:r.ssrc,packets:r.packetsReceived,energy:r.totalAudioEnergy}))
    })
    const first = await until('host voice',async()=>(await inbound()).find(r=>r.packets>60 && r.energy>0.001))
    console.log('Host voice received',first.packets,first.energy)
    await button('举手发言').click()
    const floor = ()=>api('meeting/'+roomId+'/floor',guest)
    await until('floor grant',async()=>(await floor()).you.holdsFloor)
    phase = 'publish'
    await button('麦克风').click()
    await page.waitForFunction(()=>window.__sfu.isCapturing())
    console.log('Publishing test phrase')
    const previous = await inbound()
    await until('floor returned',async()=>!(await floor()).you.holdsFloor)
    const last = await until('second host voice',async()=>(await inbound()).find(r=>{
      const base = previous.find(p=>p.ssrc===r.ssrc)
      return r.packets-(base?.packets||0)>60 && r.energy-(base?.energy||0)>0.001
    }))
    console.log('Second host voice received',last.packets,last.energy)
    phase = 'wait for second consent'
    await button('同意转写和翻译').waitFor({timeout:120000})
    await consent()
    await delay(2200)
    await button('撤回同意').click()
    await delay(3500)
    console.log('PASS remote guest received two live audio tracks, published voice and withdrew consent')
  } finally {
    await browser.close()
  }
}
async function main(mode) {
  if(mode==='prepare') return prepare()
  if(mode==='close' && !fs.existsSync(file('room.json'))) return
  const data=JSON.parse(fs.readFileSync(file('room.json'),'utf8'))
  if(mode==='join') return join(data)
  if(mode!=='close') throw Error()
  phase='end'
  const room=await api('meeting/room/'+data.roomId,data.host)
  if(room.status===1) await api('meeting/end/'+data.roomId,data.host,{})
  fs.unlinkSync(file('room.json'))
}
main(process.argv[2]).catch(e=>{
  const safe = /^(HTTP|API) [0-9]+$/.test(e.message) ? e.message : e.name
  console.error('Failed at',phase,safe)
  process.exitCode=1
})
