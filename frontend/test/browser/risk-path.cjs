const { spawn, execFileSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const puppeteer = require('../e2e/node_modules/puppeteer-core')

const port = 5176
const frontend = path.resolve(__dirname, '../..')
const repo = path.resolve(frontend, '..')
const evidenceDir = path.join(repo, 'docs/collab/evidence/c-audio')
const sha = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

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

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

async function servedHash(rel) {
  const res = await fetch(`http://127.0.0.1:${port}${rel}`)
  if (!res.ok) throw new Error(`${rel} HTTP ${res.status}`)
  const body = Buffer.from(await res.arrayBuffer())
  return { hash: sha256(body), hasToken: body.includes('protection-first') || body.includes('spectrumBands') }
}

function diskHash(rel) {
  return sha256(fs.readFileSync(path.join(frontend, rel)))
}

function assertCase(matrix, name, check) {
  const found = matrix.cases.find((item) => item.name === name)
  if (!found) throw new Error('missing case ' + name)
  check(found)
}

async function main() {
  fs.mkdirSync(evidenceDir, { recursive: true })
  const resources = [
    'src/utils/feedback-risk.js',
    'src/utils/audio-probe.js',
    'src/composables/useAudioLevels.js'
  ]
  let viteErr = ''
  const vite = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: frontend,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, FLOW_GIT_SHA: sha }
  })
  vite.stderr.on('data', (chunk) => { viteErr += chunk.toString() })
  const evidence = {
    sha,
    port,
    backendPort: 8083,
    backendStarted: false,
    database: 'not used',
    rawRecording: false,
    ok: false
  }
  try {
    await waitFor(`http://127.0.0.1:${port}/risk-harness.html?sha=${sha}`)
    const browser = await puppeteer.launch({
      executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: 'new',
      args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required']
    })
    const page = await browser.newPage()
    await page.evaluateOnNewDocument((build) => { window.__FLOW_GIT_SHA__ = build }, sha)
    page.on('pageerror', (err) => console.error('pageerror', err.message))
    page.on('console', (msg) => console.log('console', msg.type(), msg.text()))
    await page.goto(`http://127.0.0.1:${port}/risk-harness.html?sha=${sha}`, { waitUntil: 'networkidle0' })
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
    const shownSha = await page.$eval('[data-testid=build-sha]', (el) => el.textContent.trim())
    if (shownSha !== sha) throw new Error('page SHA ' + shownSha + ' != ' + sha)
    const thresholds = JSON.parse(await page.$eval('[data-testid=thresholds]', (el) => el.textContent))
    if (thresholds.narrow !== 80 || thresholds.minRms !== 0.05 || thresholds.cooldownMs !== 12000) {
      throw new Error('thresholds moved ' + JSON.stringify(thresholds))
    }
    const hostTap = JSON.parse(await page.$eval('[data-testid=tap-host]', (el) => el.textContent))
    const guestTap = JSON.parse(await page.$eval('[data-testid=tap-guest]', (el) => el.textContent))
    if (hostTap.sha !== sha || guestTap.sha !== sha) throw new Error('tap SHA mismatch')
    if (hostTap.role !== 'local-capture' || guestTap.role !== 'remote-inbound') {
      throw new Error('tap roles ' + hostTap.role + ' ' + guestTap.role)
    }
    if (!hostTap.trackId || !guestTap.trackId || hostTap.trackId === guestTap.trackId) {
      throw new Error('tap ids ' + hostTap.trackId + ' ' + guestTap.trackId)
    }
    if (hostTap.rawRecording !== false || guestTap.rawRecording !== false) throw new Error('raw recording flag')
    const positive = await page.evaluate(() => window.__audioLab.positive())
    if (!positive.latched || positive.sourceId !== 'host-local' || positive.rawRecording !== false || !positive.bands) {
      throw new Error('positive tap ' + JSON.stringify(positive))
    }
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
    const matrix = await page.evaluate(() => window.__audioLab.runMatrix())
    assertCase(matrix, 'speech', (item) => {
      if (item.alert) throw new Error('speech alerted')
    })
    assertCase(matrix, 'music', (item) => {
      if (item.alert || !item.rejects.includes('ratio-low')) throw new Error('music ' + JSON.stringify(item))
    })
    assertCase(matrix, 'beep', (item) => {
      if (item.alert) throw new Error('beep alerted')
    })
    assertCase(matrix, 'autoplay-blocked', (item) => {
      if (item.alert || !item.rejects.includes('autoplay-blocked')) throw new Error('autoplay ' + JSON.stringify(item))
    })
    assertCase(matrix, 'output-switched', (item) => {
      if (item.alert || !item.rejects.includes('output-switched')) throw new Error('switch ' + JSON.stringify(item))
    })
    assertCase(matrix, 'muted', (item) => {
      if (item.alert || !item.rejects.includes('muted')) throw new Error('muted ' + JSON.stringify(item))
    })
    assertCase(matrix, 'frequency-changed', (item) => {
      if (item.alert || !item.rejects.includes('frequency-changed')) throw new Error('glide ' + JSON.stringify(item))
    })
    assertCase(matrix, 'sampling-gap', (item) => {
      if (!item.alert || !item.gap) throw new Error('gap ' + JSON.stringify(item))
    })
    assertCase(matrix, 'protection-first', (item) => {
      if (item.alert || item.beforeAlert !== true || item.notice !== '已自动抑制疑似尖声') {
        throw new Error('protection ' + JSON.stringify(item))
      }
      if (!item.rejects.includes('protection-first')) throw new Error('protection reject ' + JSON.stringify(item))
    })
    assertCase(matrix, 'cooldown-12s', (item) => {
      if (item.during !== false || item.alert !== true || item.elapsed !== 12000) {
        throw new Error('cooldown ' + JSON.stringify(item))
      }
    })
    assertCase(matrix, 'noise-analyser', (item) => {
      if (item.alert) throw new Error('noise alerted ' + JSON.stringify(item))
      if (item.rawRecording) throw new Error('noise stored audio')
    })
    if (matrix.cases.some((item) => item.rawRecording)) throw new Error('a case stored raw audio')
    const files = {}
    for (const rel of resources) {
      const disk = diskHash(rel)
      const live = await servedHash('/' + rel)
      files[rel] = { disk, served: live.hash, match: disk === live.hash, token: live.hasToken }
      if (!live.hasToken && disk !== live.hash) throw new Error('served file is not this worktree: ' + rel)
    }
    evidence.ok = true
    evidence.thresholds = thresholds
    evidence.taps = { host: hostTap, guest: guestTap }
    evidence.positive = positive
    evidence.matrix = matrix
    evidence.files = files
    fs.writeFileSync(path.join(evidenceDir, 'browser.json'), JSON.stringify(evidence, null, 2) + '\n')
    console.log('BROWSER_RISK_PATH ok')
    await browser.close()
  } catch (err) {
    evidence.ok = false
    evidence.error = String(err && err.stack || err)
    if (viteErr) evidence.vite = viteErr.slice(-2000)
    try { fs.writeFileSync(path.join(evidenceDir, 'browser.json'), JSON.stringify(evidence, null, 2) + '\n') } catch (_) {}
    throw err
  } finally {
    vite.kill('SIGTERM')
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
