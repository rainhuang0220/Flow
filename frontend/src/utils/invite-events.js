// Our SSE stream contains only "ready", "changed" and heartbeat comments.
// Use fetch so the bearer token never appears in a URL or a cross-tab message.
export async function readInviteEvents(response, onEvent, onActivity) {
  if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error('Invitation stream unavailable')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let partial = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      onActivity()
      const lines = (partial + decoder.decode(value, { stream: true })).split('\n')
      partial = lines.pop()
      if (partial.length > 256) throw new Error('Invalid invitation stream')
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const event = line.slice(5).trim()
        if (event === 'ready' || event === 'changed') onEvent(event)
      }
    }
  } finally {
    reader.releaseLock()
  }
}

// A visible tab holds the lock. Siblings wait without opening more connections.
// A new owner always takes a snapshot after the server has registered its stream.
export function listenForInvites(account, token, refresh) {
  const name = 'flow.invites.' + account
  const lifetime = new AbortController()
  const { signal } = lifetime
  let channel
  let connection
  let timer
  let watchdog
  let failures = 0
  let initial = setTimeout(refresh, 500)
  function sync() {
    clearTimeout(initial)
    if (!signal.aborted) refresh()
  }
  function announce() {
    if (signal.aborted) return
    channel?.postMessage('sync')
    sync()
  }

  async function connect() {
    if (signal.aborted) return
    connection = new AbortController()
    function arm(ms = 45000) {
      clearTimeout(watchdog)
      watchdog = setTimeout(() => connection.abort(), ms)
    }
    arm(8000)
    try {
      const response = await fetch('/api/inbox/events', {
        signal: connection.signal, cache: 'no-store',
        headers: { Accept: 'text/event-stream', Authorization: 'Bearer ' + token }
      })
      await readInviteEvents(response, () => {
        failures = 0
        announce()
      }, arm)
    } catch {
      // A disconnected stream, buffering proxy or older deployment falls back
      // to a fresh snapshot on each retry. Back off with jitter during outages.
    } finally {
      clearTimeout(watchdog)
      connection.abort()
      if (!signal.aborted) {
        announce()
        const ms = Math.min(15000, 1000 * 2 ** Math.min(failures++, 4))
        timer = setTimeout(connect, ms * (0.8 + Math.random() * 0.4))
      }
    }
  }

  if (account && navigator.locks && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(name)
    channel.onmessage = event => { if (event.data === 'sync') sync() }
    navigator.locks.request(name, { signal }, () => {
      connect()
      return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    }).catch(() => { if (!signal.aborted) connect() })
  } else {
    connect()
  }
  return () => {
    lifetime.abort()
    connection?.abort()
    channel?.close()
    clearTimeout(initial)
    clearTimeout(timer)
    clearTimeout(watchdog)
  }
}
