// Rasterize the committed SVG brand marks (public/icons/*.svg) into the PWA PNG
// icons, using the same Chrome-for-Testing build the xplat tests drive
// (playwright-core). No new runtime dependency: icons are static assets, this
// script only regenerates them.  Run from frontend/:  node scripts/gen-pwa-icons.mjs
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// playwright-core lives in the xplat test workspace; resolve it from there.
const require = createRequire(path.join(root, 'test/xplat/lib/page.js'))
const { chromium } = require('playwright-core')

function chromiumExecutable() {
  const cache = path.join(process.env.HOME, 'Library/Caches/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : []
  for (const d of dirs) {
    const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
    if (fs.existsSync(p)) return p
    const p2 = path.join(cache, d, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium')
    if (fs.existsSync(p2)) return p2
  }
  const sys = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  return fs.existsSync(sys) ? sys : undefined
}

const iconsDir = path.join(root, 'public/icons')
const standard = fs.readFileSync(path.join(iconsDir, 'icon.svg'), 'utf8')
const maskable = fs.readFileSync(path.join(iconsDir, 'maskable.svg'), 'utf8')
const targets = [
  { file: 'icon-192.png', svg: standard, size: 192 },
  { file: 'icon-512.png', svg: standard, size: 512 },
  { file: 'maskable-512.png', svg: maskable, size: 512 },
  { file: 'apple-touch-icon.png', svg: maskable, size: 180 }
]

const browser = await chromium.launch({ executablePath: chromiumExecutable(), headless: true })
try {
  for (const t of targets) {
    const svg = t.svg.replace(/width="\d+" height="\d+"/, `width="${t.size}" height="${t.size}"`)
    const page = await browser.newPage({ viewport: { width: t.size, height: t.size }, deviceScaleFactor: 1 })
    await page.setContent(`<body style="margin:0;padding:0">${svg}</body>`)
    await page.screenshot({ path: path.join(iconsDir, t.file), clip: { x: 0, y: 0, width: t.size, height: t.size } })
    await page.close()
    console.log('wrote', t.file, `${t.size}x${t.size}`)
  }
} finally {
  await browser.close()
}