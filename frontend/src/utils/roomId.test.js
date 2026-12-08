import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatRoomId, inspectRoomId, normalizeRoomId } from './roomId.js'
import { safeReturnPath } from './return-path.js'

test('a grouped or dashed nine-digit meeting id is accepted', () => {
  assert.deepEqual(inspectRoomId('123 456 789'), { ok: true, code: 'ok', id: '123456789' })
  assert.equal(normalizeRoomId('123-456-789'), '123456789')
  assert.equal(formatRoomId('123456789'), '123 456 789')
})

test('extra digits are not trimmed into a different meeting id', () => {
  const found = inspectRoomId('1234567890')
  assert.equal(found.ok, false)
  assert.equal(found.code, 'long')
  assert.equal(normalizeRoomId('1234567890'), '')
  assert.notEqual(normalizeRoomId('1234567890123'), '123456789')
})

test('letters and other junk are not stripped down to a valid id', () => {
  assert.equal(inspectRoomId('123456789x').ok, false)
  assert.equal(inspectRoomId('123456789x').code, 'invalid')
  assert.equal(normalizeRoomId('room 123456789'), '')
})

test('a short or empty id is rejected before join', () => {
  assert.equal(inspectRoomId('12345678').code, 'short')
  assert.equal(inspectRoomId('').code, 'empty')
  assert.equal(inspectRoomId('   ').code, 'empty')
  assert.equal(normalizeRoomId('1234'), '')
})

test('login return paths stay inside the app', () => {
  assert.equal(safeReturnPath('/meeting/123456789'), '/meeting/123456789')
  assert.equal(safeReturnPath(''), '/')
  assert.equal(safeReturnPath('https://evil.example/meeting/1'), '/')
  assert.equal(safeReturnPath('//evil.example'), '/')
  assert.equal(safeReturnPath('/\\evil'), '/')
})
