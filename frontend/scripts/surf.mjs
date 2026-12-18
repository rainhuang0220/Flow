import { readFileSync } from 'node:fs'

// Only the standalone document includes the scores, piano and animation.
export function surfPage() {
  const html = readFileSync(new URL('../design/failure.html', import.meta.url), 'utf8')
  return html.replace(/<script src="\.\/([a-z/]+\.js)"><\/script>/g, (_, file) => {
    const script = readFileSync(new URL('../design/' + file, import.meta.url), 'utf8')
    return '<script>' + script + '</script>'
  })
}

const statuses = [403, 404, 500, 502, 503, 504]

function documentFor(html, status, production) {
  const mode = status ? 'data-error="' + status + '"' : 'data-surf'
  return html.replace('<html lang="zh-CN">', '<html lang="zh-CN" ' + mode +
    (production ? ' data-flow' : '') + '>')
}

export function offlineSurf() {
  return {
    name: 'flow-offline-surf',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url.split('?')[0]
        const status = statuses.find(code => path === '/' + code)
        if (path !== '/surf.html' && !status) return next()
        res.statusCode = status || 200
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(documentFor(surfPage(), status, false))
      })
    },
    generateBundle() {
      const html = surfPage()
      this.emitFile({ type: 'asset', fileName: 'surf.html', source: documentFor(html, null, true) })
      for (const status of statuses) {
        this.emitFile({ type: 'asset', fileName: 'errors/' + status + '.html', source: documentFor(html, status, true) })
      }
    }
  }
}
