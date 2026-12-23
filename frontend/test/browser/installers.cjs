// Run against the loopback install-test preview with real, local test artifacts.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createReadStream, statSync } = require('node:fs')
const { resolve } = require('node:path')
const { chromium, webkit } = require('../xplat/node_modules/playwright-core')

const base = 'http://127.0.0.1:' + Number(process.env.FLOW_INSTALL_PORT || 47173)
const source = resolve(__dirname, '../../../output/client-downloads')
const variants = [
  ['macOS', 'Apple 芯片', 'Flow-macOS-arm64-0.1.0-dev.dmg'],
  ['macOS', 'Intel', 'Flow-macOS-x64-0.1.0-dev.dmg'],
  ['Windows', 'x64', 'Flow-Windows-x64-0.1.0-dev.zip'],
  ['Windows', 'ARM64', 'Flow-Windows-arm64-0.1.0-dev.zip'],
  ['Windows', 'x86', 'Flow-Windows-x86-0.1.0-dev.zip'],
  ['Android', null, 'Flow-Android-0.1.0-dev.7.apk']
]

async function digest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function check(engine) {
  const browser = await engine.launch(engine === chromium
    ? { executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }
    : {})
  try {
    const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1280, height: 800 } })
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await page.goto(base + '/?install=1')
    const dot = page.getByRole('button', { name: '安装 Flow' })
    const modal = page.getByTestId('install-dialog')
    await modal.waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await page.waitForURL(base + '/')
    await dot.click()
    await modal.locator('summary').click()
    for (const [platform, arch, filename] of variants) {
      if (arch) await modal.getByLabel(platform + ' 芯片架构').selectOption({ label: arch })
      const link = modal.getByRole('link', { name: '下载 ' + platform })
      assert.equal(await link.getAttribute('href'), '/downloads/' + filename)
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
      assert.equal(download.suggestedFilename(), filename)
      const original = resolve(source, filename)
      const path = await download.path()
      assert.equal(statSync(path).size, statSync(original).size)
      const expected = await digest(original)
      assert.equal(await digest(path), expected)
      assert.equal(await modal.locator('section').filter({ hasText: platform }).locator('code').textContent(), expected)
      assert.equal(page.url(), base + '/')
      await download.delete()
      console.log('PASS', engine.name(), filename, expected)
    }
    await page.keyboard.press('Escape')
    await modal.waitFor({ state: 'detached' })
    assert(await dot.evaluate(el => document.activeElement === el))
    for (const [width, height] of [[390, 844], [320, 568], [740, 360]]) {
      await page.setViewportSize({ width, height })
      await dot.press('Enter')
      await modal.locator('summary').click()
      assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      await modal.getByRole('button', { name: '关闭安装窗口' }).click()
      await modal.waitFor({ state: 'detached' })
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

async function main() {
  const missing = await fetch(base + '/downloads/missing.zip', { headers: { Accept: 'text/html' } })
  assert.equal(missing.status, 404)
  for (const engine of [chromium, webkit]) await check(engine)
}

main().catch(err => { console.error(err); process.exitCode = 1 })
