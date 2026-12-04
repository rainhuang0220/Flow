import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyApiError,
  classifyInboundMedia,
  classifyPeerState,
  classifyPermission,
  classifyWebSocketClose,
  insecureContext
} from './connection-diagnostics.js'

test('localhost http is not an insecure-context failure', () => {
  assert.equal(insecureContext({ hostname: 'localhost' }, false), null)
  assert.equal(insecureContext({ hostname: '127.0.0.1' }, false), null)
})

test('a LAN address without TLS cannot be called a generic disconnect', () => {
  const found = insecureContext({ hostname: '192.168.1.20' }, false)
  assert.equal(found.code, 'insecure_context')
  assert.equal(found.fatal, false)
})

test('api, websocket, ice, and dtls stay distinct', () => {
  assert.equal(classifyApiError({ code: 'ERR_NETWORK' }).code, 'api_unreachable')
  assert.equal(classifyApiError({ response: { status: 401 }, message: '请先登录' }).code, 'api_unauthorized')
  assert.equal(classifyWebSocketClose({ code: 1006 }, false).code, 'websocket_closed')
  assert.equal(classifyPeerState({ ice: 'failed', connection: 'failed' }).code, 'ice_failed')
  assert.equal(classifyPeerState({ ice: 'connected', connection: 'failed' }).code, 'dtls_failed')
})

test('connected with zero audio packets is not an ICE failure', () => {
  const early = classifyInboundMedia({
    ice: 'connected', inboundAudioPackets: 0, remoteAudioTracks: 1, elapsedMs: 1000
  })
  assert.equal(early, null)
  const silent = classifyInboundMedia({
    ice: 'connected', inboundAudioPackets: 0, remoteAudioTracks: 1, elapsedMs: 8000
  })
  assert.equal(silent.code, 'media_silent')
  assert.equal(silent.fatal, false)
  const flowing = classifyInboundMedia({
    ice: 'connected', inboundAudioPackets: 4, remoteAudioTracks: 1, elapsedMs: 8000
  })
  assert.equal(flowing, null)
})

test('microphone denial is a permission problem', () => {
  assert.equal(classifyPermission({ name: 'NotAllowedError' }).code, 'permission_denied')
  assert.equal(classifyPermission({ name: 'NotFoundError' }).code, 'device_missing')
})
