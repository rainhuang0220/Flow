import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Only the official client site ships these public development builds.
// Keep large binaries out of self-hosted builds and the Android WebView.
const directory = fileURLToPath(new URL('../../output/client-downloads/', import.meta.url))
const candidates = [
  ['macOS', 'Apple 芯片', 'Flow-macOS-arm64-0.1.0-dev.dmg', '09bdedecc6b9c4ccd85ed3c741859482f617bb2af84132f4b53c6c6ebbf7f78b'],
  ['macOS', 'Intel', 'Flow-macOS-x64-0.1.0-dev.dmg', 'd4b2f0238290744f5760ef0c6943536c883bce021a32e510197b0fcc8daf3b9a'],
  ['Windows', 'x64', 'Flow-Windows-x64-0.1.0-dev.zip', '06533bfe6cd3304193165580bbbafb2b0bbb9960c72bf250346d29065ec322e2'],
  ['Windows', 'ARM64', 'Flow-Windows-arm64-0.1.0-dev.zip', '2d1283cb37c0be793dc0e9dc02a2526294e674e2b4094c5a8c2edb148170f686'],
  ['Windows', 'x86', 'Flow-Windows-x86-0.1.0-dev.zip', '44931af00a2cb3ba78ad093f39b55295008e917b324d11bbd201c27d8a9c4169'],
  ['Android', '通用', 'Flow-Android-0.1.0-dev.apk', 'aa0c800550673d8095357bde9160a2407fb39ee3fb28cffb43dcd16930a5812e']
]
const mime = { dmg: 'application/x-apple-diskimage', zip: 'application/zip', apk: 'application/vnd.android.package-archive' }

async function verify(path, sha256) {
  const stat = lstatSync(path)
  if (!stat.isFile()) throw Error('Expected a regular installer file: ' + path)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (hash.digest('hex') !== sha256) throw Error('Installer checksum mismatch: ' + path)
  return stat
}

async function listFiles(dir, requireAll = false) {
  const files = new Map()
  for (const [platform, arch, file, sha256] of candidates) {
    const path = join(dir, file)
    if (!requireAll && !existsSync(path)) continue
    const { size, mtimeMs } = await verify(path, sha256)
    files.set('/downloads/' + file, { path, mtimeMs, platform, arch, file, size, sha256 })
  }
  return files
}

// Never let Vite answer a missing installer request with the SPA's index.html.
function serveDownloads(server, files) {
  server.middlewares.use((req, res, next) => {
    const url = req.url.split('?')[0]
    if (!url.startsWith('/downloads/')) return next()
    const item = files.get(url)
    const stat = item && lstatSync(item.path, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size !== item.size || stat.mtimeMs !== item.mtimeMs) {
      res.writeHead(404).end()
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    res.setHeader('Content-Type', mime[item.file.split('.').pop()])
    res.setHeader('Content-Disposition', 'attachment; filename="' + item.file + '"')
    res.setHeader('Content-Length', item.size)
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'HEAD') return res.end()
    const stream = createReadStream(item.path)
    res.on('close', () => stream.destroy())
    stream.on('error', () => res.destroy()).pipe(res)
  })
}

const local = host => [undefined, false, 'localhost', '127.0.0.1', '::1'].includes(host)

export function clientDownloads() {
  let files = new Map()
  return {
    name: 'flow-client-downloads',
    async config(config, { command, mode, isPreview }) {
      const dev = command === 'serve' && !isPreview && local(config.server?.host)
      const clientBuild = command === 'build' && mode === 'clients'
      if (process.env.VITE_PACKAGED !== '1' && (dev || clientBuild)) {
        files = await listFiles(directory, clientBuild)
      }
      const catalog = Array.from(files.values(), ({ platform, arch, file, size, sha256 }) =>
        ({ platform, arch, file, size, sha256 }))
      return { define: { 'import.meta.env.FLOW_INSTALLERS': JSON.stringify(catalog) } }
    },
    configureServer(server) {
      serveDownloads(server, files)
    },
    async configurePreviewServer(server) {
      const { root, build, preview } = server.config
      const dest = resolve(root, build.outDir, 'downloads')
      serveDownloads(server, local(preview.host) ? await listFiles(dest) : new Map())
    },
    async writeBundle({ dir }) {
      if (!files.size) return
      const dest = join(dir, 'downloads')
      await mkdir(dest, { recursive: true })
      for (const { path, file, sha256 } of files.values()) {
        const output = join(dest, file)
        await copyFile(path, output)
        await verify(output, sha256)
      }
    }
  }
}
