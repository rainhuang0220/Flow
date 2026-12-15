import { test } from 'node:test'
import assert from 'node:assert/strict'
import { levelRingGeometry } from './level-ring.js'

test('silence is an empty arc and full scale is a closed ring', () => {
  const silent = levelRingGeometry(0)
  const full = levelRingGeometry(1)
  assert.equal(silent.dash, 0)
  assert.equal(silent.clamped, 0)
  assert.equal(full.dash, full.circumference)
  assert.equal(full.clamped, 1)
})

test('the arc length is the RMS fraction of the circumference', () => {
  const half = levelRingGeometry(0.5)
  assert.ok(Math.abs(half.dash - half.circumference / 2) < 1e-9)
  const quarter = levelRingGeometry(0.25, 6)
  assert.ok(Math.abs(quarter.dash - 2 * Math.PI * 6 * 0.25) < 1e-9)
})

test('out of range levels cannot wrap past one ring', () => {
  assert.equal(levelRingGeometry(2).clamped, 1)
  assert.equal(levelRingGeometry(-0.4).dash, 0)
  assert.equal(levelRingGeometry(Number.NaN).dash, 0)
  assert.equal(levelRingGeometry(undefined).dash, 0)
})
