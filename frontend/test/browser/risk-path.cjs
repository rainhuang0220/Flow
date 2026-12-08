const { spawn } = require('child_process')
const puppeteer = require('../e2e/node_modules/puppeteer-core')

const port = 3191

function waitFor(url) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(url)
        if (res.ok || res.status === 404) return resolve()
      } catch (_) {}
      if (Date.now() - started > 20000) return reject(new Error('vite did not start'))
      setTimeout(tick, 200)
    }
    tick()
  })
}

async function main() {
  const vite = spawn('npx', ['vite', '--port', String(port), '--strictPort'], {
    cwd: __dirname + '/../..',
    stdio: 'ignore'
  })
  try {
    await waitFor(`http://localhost:${port}/risk-harness.html`)
    const browser = await puppeteer.launch({
      executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: 'new',
      args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required']
    })
    const page = await browser.newPage()
    page.on('pageerror', (err) => console.error('pageerror', err.message))
    page.on('console', (msg) => console.log('console', msg.type(), msg.text()))
    await page.goto(`http://localhost:${port}/risk-harness.html`, { waitUntil: 'networkidle0' })
    try {
      await page.waitForSelector('[data-testid=feedback-risk]', { timeout: 8000 })
    } catch (err) {
      const debug = await page.evaluate(() => ({
        body: document.body.innerText.slice(0, 400),
        debug: window.__riskDebug || null
      }))
      console.error(JSON.stringify(debug))
      throw err
    }
    const text = await page.$eval('[data-testid=feedback-risk]', (el) => el.textContent)
    if (!text.includes('疑似啸叫')) throw new Error('banner text missing: ' + text)
    await page.click('[data-testid=risk-mute-speaker]')
    const state = await page.evaluate(() => ({
      speakerMuted: document.body.dataset.speakerMuted,
      micLive: document.body.dataset.micLive
    }))
    if (state.speakerMuted !== 'true' || state.micLive !== 'true') {
      throw new Error('mute speaker changed the wrong devices ' + JSON.stringify(state))
    }
    await page.click('[data-testid=risk-dismiss]')
    await page.waitForSelector('[data-testid=risk-clear]', { timeout: 2000 })
    console.log('BROWSER_RISK_PATH ok')
    await browser.close()
  } finally {
    vite.kill('SIGTERM')
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
