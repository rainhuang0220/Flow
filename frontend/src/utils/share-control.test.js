import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shareDockLabel } from './share-control.js'

test('sharing puts 停止共享 on the button', () => {
  const label = shareDockLabel({ sharing: true })
  assert.equal(label.visible, '停止共享')
  assert.equal(label.title, '停止共享')
})

test('an idle desktop button says 共享屏幕 and a narrow one says 共享', () => {
  assert.equal(shareDockLabel({ sharing: false }).visible, '共享屏幕')
  assert.equal(shareDockLabel({ sharing: false, narrow: true }).visible, '共享')
  assert.equal(shareDockLabel({ sharing: true, narrow: true }).visible, '停止共享')
})

test('a hosted member without the right asks instead of starting', () => {
  assert.equal(shareDockLabel({
    hosted: true, holdsScreen: false, isHost: false, requested: false
  }).visible, '申请共享')
  assert.equal(shareDockLabel({
    hosted: true, holdsScreen: false, isHost: false, requested: true
  }).visible, '取消申请')
  assert.equal(shareDockLabel({
    hosted: true, holdsScreen: true, isHost: false, sharing: false
  }).visible, '共享屏幕')
})

test('a blocked share keeps a short label and explains in the title', () => {
  const label = shareDockLabel({
    blocked: true,
    blockText: '手机浏览器不开放主动共享屏幕；你仍可观看他人共享并批注，发起共享请用桌面端'
  })
  assert.equal(label.visible, '共享屏幕')
  assert.match(label.title, /手机浏览器/)
})
