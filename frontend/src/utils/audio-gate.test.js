import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAudioGate } from './audio-gate.js'

test('a close during an in-flight open stays the newer intent', () => {
  const gate = createAudioGate()
  const opening = gate.open()
  const closing = gate.close()
  assert.equal(gate.current(opening), false)
  assert.equal(gate.current(closing), true)
  const reopened = gate.open()
  assert.equal(gate.current(closing), false)
  assert.equal(gate.current(reopened), true)
})
