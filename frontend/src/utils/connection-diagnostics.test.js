import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyApiError,
  classifyInboundMedia,
  classifyPeerState,
  classifyPermission,
  classifyWebSocketClose,
  countExpectedAudioSenders,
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
  const lost = classifyPeerState({ ice: 'disconnected', connection: 'disconnected', everConnected: true })
  assert.equal(lost.code, 'media_path_lost')
  assert.equal(lost.fatal, false)
  assert.equal(classifyPeerState({ ice: 'connected', connection: 'failed', everConnected: true }).code, 'media_path_lost')
  assert.equal(classifyPeerState({ ice: 'failed', connection: 'failed', everConnected: true }).code, 'media_path_lost')
})

test('expected-audio counting: solo, unpublished, muted, no-right are all zero', () => {
  assert.equal(countExpectedAudioSenders([]), 0) // 单人房间
  assert.equal(countExpectedAudioSenders(null), 0)
  assert.equal(countExpectedAudioSenders([{ hasAudioTrack: false, muted: false }]), 0) // 成员未加入媒体
  assert.equal(countExpectedAudioSenders([{ hasAudioTrack: true, muted: true }]), 0) // 已静音
  assert.equal(countExpectedAudioSenders([{ hasAudioTrack: true, muted: false, canSpeak: false }]), 0) // 无发言权
  assert.equal(countExpectedAudioSenders([{ hasAudioTrack: true, muted: false }]), 1) // 自由发言
  assert.equal(countExpectedAudioSenders([{ hasAudioTrack: true, muted: false, canSpeak: true }]), 1)
  assert.equal(countExpectedAudioSenders([
    { hasAudioTrack: true, muted: true },
    { hasAudioTrack: true, muted: false },
    { hasAudioTrack: false, muted: false }
  ]), 1)
})

test('media silence is only claimed for expected senders after a full window', () => {
  const base = { ice: 'connected', expectedAudioSenders: 1, inboundAudioPackets: 0, elapsedMs: 10000 }
  assert.equal(classifyInboundMedia({ ...base, expectedAudioSenders: 0 }), null) // 单人/全静音/无发言权
  assert.equal(classifyInboundMedia({ ...base, elapsedMs: 9999 }), null) // 观测窗口未满
  assert.equal(classifyInboundMedia({ ...base, inboundAudioPackets: 1 }), null) // DTX 舒适噪声也算媒体
  assert.equal(classifyInboundMedia({ ...base, ice: 'disconnected' }), null) // ICE 故障归 ICE 分类
  assert.equal(classifyInboundMedia({ ...base, ice: 'completed' }).code, 'media_silent')
  const found = classifyInboundMedia(base)
  assert.equal(found.code, 'media_silent')
  assert.equal(found.fatal, false)
})

test('microphone denial is a permission problem', () => {
  assert.equal(classifyPermission({ name: 'NotAllowedError' }).code, 'permission_denied')
  assert.equal(classifyPermission({ name: 'NotFoundError' }).code, 'device_missing')
})
