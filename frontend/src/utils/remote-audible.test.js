import { test } from 'node:test'
import assert from 'node:assert/strict'
import { liveAudioTrack, remoteAudible } from './remote-audible.js'

function player(over = {}) {
  return { paused: false, muted: false, ended: false, volume: 1, ...over }
}

function track(over = {}) {
  return { readyState: 'live', enabled: true, muted: false, ...over }
}

test('a playing element with a live track is audible', () => {
  assert.equal(remoteAudible({ element: player(), track: track() }), true)
})

test('blocked, paused, muted, ended, silent, and missing players are not audible', () => {
  const live = track()
  assert.equal(remoteAudible({ element: player(), track: live, blocked: true }), false)
  assert.equal(remoteAudible({ element: player({ paused: true }), track: live }), false)
  assert.equal(remoteAudible({ element: player({ muted: true }), track: live }), false)
  assert.equal(remoteAudible({ element: player({ ended: true }), track: live }), false)
  assert.equal(remoteAudible({ element: player({ volume: 0 }), track: live }), false)
  assert.equal(remoteAudible({ element: null, track: live }), false)
  assert.equal(remoteAudible({ element: player(), track: null }), false)
  assert.equal(remoteAudible({ element: player(), track: track({ readyState: 'ended' }) }), false)
  assert.equal(remoteAudible({ element: player(), track: track({ enabled: false }) }), false)
  assert.equal(remoteAudible({ element: player(), track: track({ muted: true }) }), false)
})

test('a video-only stream has no live audio until a track arrives', () => {
  const ended = track({ readyState: 'ended' })
  const stream = { getAudioTracks: () => [ended] }
  assert.equal(liveAudioTrack(stream), null)
  const added = track()
  stream.getAudioTracks = () => [ended, added]
  assert.equal(liveAudioTrack(stream), added)
})
