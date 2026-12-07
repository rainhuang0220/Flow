import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyText } from './copy-text.js'

function installDom({ commandOk, write }) {
  const copied = []
  globalThis.document = {
    body: {
      appendChild() {},
      removeChild() {}
    },
    createElement() {
      return {
        value: '',
        style: {},
        setAttribute() {},
        focus() {},
        select() { copied.push(this.value) },
        remove() {}
      }
    },
    execCommand(name) {
      assert.equal(name, 'copy')
      return commandOk
    }
  }
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: write } },
    configurable: true,
    writable: true
  })
  return copied
}

test('a rejected async clipboard still copies the bare text', async () => {
  const copied = installDom({
    commandOk: true,
    write: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }) }
  })
  assert.equal(await copyText('https://flow.example/meeting/123456789'), true)
  assert.deepEqual(copied, ['https://flow.example/meeting/123456789'])
})

test('async clipboard is used when the command copy does not stick', async () => {
  let written = ''
  installDom({
    commandOk: false,
    write: async (value) => { written = value }
  })
  assert.equal(await copyText('https://flow.example/meeting/123456789'), true)
  assert.equal(written, 'https://flow.example/meeting/123456789')
})

test('both copy paths failing is not reported as success', async () => {
  installDom({
    commandOk: false,
    write: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }) }
  })
  assert.equal(await copyText('https://flow.example/meeting/123456789'), false)
})
