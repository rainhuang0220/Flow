import { readFileSync } from 'node:fs'
import { zipSync } from 'fflate'

const filename = 'Flow-Live-Mac.zip'
const directory = new URL('../../tools/meeting-transcript/', import.meta.url)
// Ship source from an explicit allowlist. Never include models, developer
// caches, credentials, test fixtures or recordings from the working tree.
const sources = [
  'Flow.command', 'MAC.md', 'requirements-mac.lock', 'mac_app.py', 'mac_files.json',
  'mac_models.py', 'serve_notes.py', 'live_notes.py', 'text_minutes.py', 'local_notes.py',
  'model_pack.py', 'record.py', 'select_minutes.py', 'memory_asr.py', 'infer_moss.py',
  'journal/__init__.py', 'journal/journal.py'
]

export function companionArchive() {
  const entries = {
    'Flow-Live-Mac/LICENSE': [readFileSync(new URL('../../LICENSE', directory)), { mtime: new Date(2026, 0, 1) }]
  }
  for (const file of sources) {
    const mode = file === 'Flow.command' ? 0o100755 : 0o100644
    entries['Flow-Live-Mac/' + file] = [
      readFileSync(new URL(file, directory)),
      { os: 3, attrs: (mode << 16) >>> 0, mtime: new Date(2026, 0, 1) }
    ]
  }
  return zipSync(entries, { level: 6 })
}

export function companionDownload() {
  return {
    name: 'flow-local-companion',
    configureServer(server) {
      server.middlewares.use('/' + filename, (req, res) => {
        res.setHeader('Content-Type', 'application/zip')
        res.setHeader('Cache-Control', 'no-store')
        res.end(companionArchive())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: filename, source: companionArchive() })
    }
  }
}
