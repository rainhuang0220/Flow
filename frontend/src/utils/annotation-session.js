// Views own their canvas and geometry. Keep normalized ink, ownership and
// visibility per share so that changing views never creates duplicate ink.
export function createAnnotationSession(share = '', snapshot = {}) {
  const strokes = []
  const active = new Map()
  const views = new Set()
  const hidden = new Set()
  // Fixed-page ink is already rasterized on the local still. Keep it off the
  // live plane until explicitly restored, even when the source cannot signal
  // page turns. Marks drawn after the freeze belong to the live view.
  const pinned = new Set()
  const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(16)
  let seq = 0
  let revision = snapshot.rev || 0
  for (const s of snapshot.strokes || []) {
    const restored = { ...s, points: s.points || [] }
    if (s.done) strokes.push(restored)
    else active.set(s.id, restored)
  }
  function start(id, owner, color, points = []) {
    const stroke = { id, owner, color, points }
    active.set(id, stroke)
    return stroke
  }
  function append(stroke, points) {
    if (!stroke || active.get(stroke.id) !== stroke || !points?.length) return
    const from = stroke.points.length
    stroke.points.push(...points)
    for (const view of views) view.drawStroke(stroke, from)
  }
  function finish(stroke) {
    if (!stroke || active.get(stroke.id) !== stroke) return
    active.delete(stroke.id)
    strokes.push(stroke)
    for (const view of views) view.refresh?.()
  }
  function clear() {
    revision++
    strokes.length = 0
    active.clear()
    hidden.clear()
    pinned.clear()
    for (const view of views) view.reset()
  }
  function undo(owner, id) {
    const i = strokes.findLastIndex(s => s.owner === owner && (id ? s.id === id : !pinned.has(s.id)))
    if (i < 0) return
    const [removed] = strokes.splice(i, 1)
    pinned.delete(removed.id)
    redraw()
    return removed.id
  }
  function redraw() {
    for (const view of views) {
      view.refresh?.()
      view.redraw?.()
    }
  }
  function receive(data, from) {
    if ((data.share || '') !== share || (share && data.rev !== revision)) return
    const stroke = active.get(data.id)
    switch (data.type) {
      case 'anno-start': start(data.id, from, data.color); break
      case 'anno-points': if (stroke?.owner === from) append(stroke, data.points); break
      case 'anno-end': if (stroke?.owner === from) finish(stroke); break
      case 'anno-clear': clear(); break
      case 'anno-undo': undo(from, data.id); break
      case 'anno-focus':
      case 'anno-laser':
        for (const view of views) view.pointer?.(data)
        break
    }
  }
  return {
    strokes, active, hidden, append, finish, clear, undo, redraw, receive, share,
    pinned,
    pin() {
      for (const s of [...strokes,...active.values()]) pinned.add(s.id)
      redraw()
    },
    restore() { pinned.clear(); redraw() },
    get rev() { return revision },
    begin(owner, color, point) { return start(owner + '-' + prefix + '-' + (++seq), owner, color, [point]) },
    attach(view) {
      views.add(view)
      return () => views.delete(view)
    }
  }
}
