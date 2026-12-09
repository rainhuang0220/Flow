const assert = require('node:assert/strict')
const { mkdirSync } = require('node:fs')
const { randomBytes } = require('node:crypto')
const path = require('node:path')
const puppeteer = require('../e2e/node_modules/puppeteer-core')

const base = process.env.FLOW_FRIENDS_URL || 'http://127.0.0.1:5186'
const shots = process.env.FLOW_FRIENDS_SHOTS || '/tmp/flow-friends-shots'
const password = 'FlowFriends!23'
const tag = randomBytes(3).toString('hex')
const ada = { username: `ada${tag}`, displayName: 'Ada' }
const bob = { username: `bob${tag}`, displayName: 'Bob' }
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

mkdirSync(shots, { recursive: true })

async function api(pathname, data) {
  const response = await fetch(base + '/api' + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data)
  })
  const body = await response.json()
  assert.equal(body.code, 200, pathname + ' ' + body.message)
  return body.data
}

async function until(page, label, predicate) {
  const started = Date.now()
  let last = ''
  while (Date.now() - started < 8000) {
    last = await page.evaluate(predicate)
    if (last === true) return
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  const text = await page.evaluate(() => document.body.innerText.slice(0, 400))
  throw new Error(label + ' :: ' + text)
}

async function openFriends(page, person) {
  const data = await api('/auth/login', { username: person.username, password })
  await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 8000 })
  await page.evaluate(login => {
    for (const key of ['token', 'userId', 'username', 'displayName', 'role']) {
      localStorage.setItem(key, String(login[key] ?? ''))
    }
  }, data)
  await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 8000 })
  await until(page, 'home', () => document.body.innerText.includes('加入会议'))
  await page.evaluate(() => document.querySelector('[data-testid=open-friends]').click())
  await until(page, 'panel', () => !!document.querySelector('[data-testid=friends-page]'))
}

async function press(page, selector) {
  await page.evaluate(sel => document.querySelector(sel).click(), selector)
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(shots, name + '.png') })
  console.log('shot', name)
}

async function main() {
  await api('/auth/register', { ...ada, password })
  await api('/auth/register', { ...bob, password })
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: 'new',
    args: ['--no-sandbox']
  })
  try {
    const deskContext = await browser.createBrowserContext()
    const phoneContext = await browser.createBrowserContext()
    const desktop = await deskContext.newPage()
    const phone = await phoneContext.newPage()
    await desktop.setViewport({ width: 1280, height: 800 })
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await openFriends(desktop, ada)
    await openFriends(phone, bob)
    await until(desktop, 'empty', () => document.body.innerText.includes('还没有好友') && document.body.innerText.includes('加入会议'))
    await shot(desktop, 'desktop-empty')

    await press(desktop, '[data-testid=friends-add]')
    await until(desktop, 'dialog', () => !!document.querySelector('[data-testid=add-dialog]'))
    await desktop.type('[data-testid=lookup-username]', bob.username)
    await press(desktop, '[data-testid=lookup-submit]')
    await until(desktop, 'lookup', () => {
      const node = document.querySelector('[data-testid=lookup-result]')
      return !!(node && node.textContent.includes('Bob'))
    })
    await shot(desktop, 'desktop-lookup')
    await press(desktop, '[data-testid=lookup-send]')
    await until(desktop, 'sent', () => document.body.innerText.includes('等待对方接受'))

    await phone.reload({ waitUntil: 'domcontentloaded', timeout: 8000 })
    await until(phone, 'badge', () => !!document.querySelector('[data-testid=friends-request-count]'))
    await press(phone, '[data-testid=friends-requests]')
    await until(phone, 'accept', () => !!document.querySelector('[data-testid=request-accept]'))
    await shot(phone, 'phone-requests')
    await press(phone, '[data-testid=request-accept]')
    await until(phone, 'added', () => document.body.innerText.includes('已添加'))

    await desktop.reload({ waitUntil: 'domcontentloaded', timeout: 8000 })
    await until(desktop, 'row', () => {
      const row = document.querySelector('[data-testid=friend-row]')
      return !!(row && row.textContent.includes('Bob'))
    })
    await desktop.type('[data-testid=friends-search]', 'bo')
    await until(desktop, 'filtered', () => {
      const row = document.querySelector('[data-testid=friend-row]')
      return !!(row && row.textContent.toLowerCase().includes('bob'))
    })
    await shot(desktop, 'desktop-list')
    await phone.reload({ waitUntil: 'domcontentloaded', timeout: 8000 })
    await until(phone, 'phone list', () => !!document.querySelector('[data-testid=friend-row]'))
    await shot(phone, 'phone-list')

    await press(desktop, '[data-testid=friend-more]')
    await press(desktop, '[data-testid=friend-remove]')
    await press(desktop, '[data-testid=friend-remove-confirm]')
    await until(desktop, 'removed', () => document.body.innerText.includes('还没有好友'))
    const gone = await phone.evaluate(async (name) => {
      const response = await fetch('/api/friends?limit=20', {
        headers: { authorization: 'Bearer ' + localStorage.getItem('token') }
      })
      const body = await response.json()
      return !(body.data.items || []).some(item => item.username === name)
    }, bob.username)
    assert.equal(gone, true)
    console.log('PASS friends lookup request accept list remove')
    console.log('shots', shots)
  } finally {
    await browser.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
