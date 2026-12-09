export const columns = 17
export const rows = 13
export const moves = [
  { key: 'up', x: 0, y: -1 },
  { key: 'left', x: -1, y: 0 },
  { key: 'down', x: 0, y: 1 },
  { key: 'right', x: 1, y: 0 }
]

const start = { x: 7, y: 11 }
const sentryHomes = [{ x: 7, y: 1 }, { x: 13, y: 5 }, { x: 1, y: 5 }, { x: 15, y: 7 }, { x: 3, y: 1 }]
const corners = [{ x: 1, y: 1 }, { x: 15, y: 11 }, { x: 15, y: 1 }, { x: 1, y: 11 }]
const sameTile = (a, b) => a.x === b.x && a.y === b.y
export const tileId = ({ x, y }) => y * columns + x

function maze(stage) {
  let seed = (Math.imul(stage, 0x9e3779b9) ^ 0xcafef00d) >>> 0
  const pick = length => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 4294967296 * length)
  }
  const walls = Array.from({ length: rows }, () => Array(columns).fill(true))
  const path = [start]
  walls[start.y][start.x] = false
  while (path.length) {
    const { x, y } = path[path.length - 1]
    const available = moves.filter(move => walls[y + 2 * move.y]?.[x + 2 * move.x] === true)
    if (!available.length) { path.pop(); continue }
    const move = available[pick(available.length)]
    walls[y + move.y][x + move.x] = false
    walls[y + 2 * move.y][x + 2 * move.x] = false
    path.push({ x: x + 2 * move.x, y: y + 2 * move.y })
  }
  // Open connectors to create loops around the sentries, including a clear start lane.
  const connectors = []
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 1; x < columns - 1; x++) {
      if ((x % 2) !== (y % 2) && walls[y][x]) connectors.push({ x, y })
    }
  }
  const loops = Math.min(connectors.length, Math.max(7, 14 - Math.floor(stage / 2)))
  for (let i = 0; i < loops; i++) {
    const [{ x, y }] = connectors.splice(pick(connectors.length), 1)
    walls[y][x] = false
  }
  walls[start.y][start.x - 1] = false
  walls[start.y][start.x + 1] = false
  return walls
}

export function stepMs(stage) {
  return 68 + 78 / (1 + (stage - 1) * .16)
}

function resetActors(run) {
  run.player = { ...start, from: start, angle: Math.PI }
  run.sentries = sentryHomes.slice(0, Math.min(5, 2 + Math.floor((run.stage - 1) / 2))).map((home, i) => ({
    ...home, from: home, home, wait: 0, pace: i / 5
  }))
  run.direction = null
  run.queued = null
  run.power = 0
}

export function loadStage(run, stage) {
  run.stage = stage
  run.walls = maze(stage)
  run.pellets = new Map()
  run.walls.forEach((row, y) => row.forEach((wall, x) => {
    if (!wall && !sameTile({ x, y }, start)) run.pellets.set(tileId({ x, y }), 1)
  }))
  for (const point of corners.slice(0, Math.max(2, 4 - Math.floor((stage - 1) / 3)))) {
    run.pellets.set(tileId(point), 2)
  }
  resetActors(run)
  run.status = 'ready'
  return run
}

export function newRun() {
  return loadStage({ hp: 3, score: 0 }, 1)
}

function neighbors(run, point) {
  return moves.map(move => ({ x: point.x + move.x, y: point.y + move.y }))
    .filter(({ x, y }) => run.walls[y]?.[x] === false)
}

function distances(run) {
  const queue = [run.player]
  const distance = new Map([[tileId(run.player), 0]])
  for (let i = 0; i < queue.length; i++) {
    const point = queue[i]
    for (const next of neighbors(run, point)) {
      if (distance.has(tileId(next))) continue
      distance.set(tileId(next), distance.get(tileId(point)) + 1)
      queue.push(next)
    }
  }
  return distance
}

function moveActor(actor, point) {
  actor.from = { x: actor.x, y: actor.y }
  actor.x = point.x
  actor.y = point.y
}

function contact(run, sentry) {
  if (sentry.wait || !sameTile(sentry, run.player)) return false
  if (run.power > 0) {
    run.score += 200
    Object.assign(sentry, sentry.home, { from: sentry.home, wait: 15 })
    return false
  }
  run.hp--
  if (run.hp) resetActors(run)
  run.status = run.hp ? 'hit' : 'over'
  return true
}

export function advance(run) {
  if (run.status !== 'playing') return
  const { player, stage } = run
  const canMove = move => move && run.walls[player.y + move.y]?.[player.x + move.x] === false
  if (canMove(run.queued)) {
    run.direction = run.queued
    run.queued = null
  }
  const move = run.direction
  if (canMove(move)) {
    moveActor(player, { x: player.x + move.x, y: player.y + move.y })
    player.angle = Math.atan2(move.y, move.x)
  } else {
    moveActor(player, player)
  }
  run.power = Math.max(0, run.power - stepMs(stage))
  const pellet = run.pellets.get(tileId(player))
  if (pellet) {
    run.pellets.delete(tileId(player))
    run.score += pellet === 2 ? 50 : 10
    if (pellet === 2) run.power = 1500 + 3500 / (1 + (stage - 1) * .22)
  }

  let distance
  for (const sentry of run.sentries) {
    if (sentry.wait) {
      sentry.wait--
      continue
    }
    if (contact(run, sentry)) return
    if (sentry.wait) continue
    sentry.pace += (.92 - .48 / (1 + (stage - 1) * .16)) * (run.power ? .68 : 1)
    if (sentry.pace < 1) { moveActor(sentry, sentry); continue }
    sentry.pace -= 1
    distance ??= distances(run)
    const options = neighbors(run, sentry)
    const order = run.power ? -1 : 1
    const next = options.reduce((best, point) => order * (distance.get(tileId(point)) - distance.get(tileId(best))) < 0 ? point : best)
    moveActor(sentry, next)
    if (contact(run, sentry)) return
  }
  if (!run.pellets.size) run.status = 'clear'
}
