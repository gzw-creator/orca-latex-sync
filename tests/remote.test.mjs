import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { OverleafRemote } from '../src/remote.mjs'

function mockSite(site = 'https://latex.cstcloud.cn') {
  const state = { text: '原始文本 😀\n', version: 1, writes: 0, type: 'sharejs-text-ot', loseWrite: false }
  class Socket extends EventEmitter {
    constructor() {
      super()
      this.socket = { connect: () => queueMicrotask(() => super.emit('joinProjectResponse', { project: { rootFolder: [{ docs: [{ _id: 'doc', name: 'main.tex' }] }] }, permissionsLevel: 'owner' })) }
    }
    emit(name, ...args) {
      if (name === 'joinDoc') {
        const callback = args.at(-1)
        queueMicrotask(() => callback(null, state.text.split('\n').map(s => unescape(encodeURIComponent(s))), state.version, [], {}, state.type))
        return this
      }
      if (name === 'applyOtUpdate') {
        const [, update, callback] = args
        state.writes++
        assert.equal(update.v, state.version)
        if (!state.loseWrite) {
          for (const op of update.op) {
            if ('d' in op) {
              assert.equal(state.text.slice(op.p, op.p + op.d.length), op.d)
              state.text = state.text.slice(0, op.p) + state.text.slice(op.p + op.d.length)
            } else state.text = state.text.slice(0, op.p) + op.i + state.text.slice(op.p)
          }
        }
        state.version++
        queueMicrotask(() => callback(null))
        return this
      }
      return super.emit(name, ...args)
    }
  }
  const sandbox = vm.createContext({ window: { io: { connect: origin => { assert.equal(origin, site); return new Socket() } } }, document: { querySelector: () => null }, location: { origin: site }, URL, setTimeout, clearTimeout, escape })
  const page = {
    goto: async url => { assert.equal(new URL(url).origin, site) }, waitForFunction: async () => {}, close: async () => {},
    evaluate: (fn, data) => vm.runInContext('(' + fn.toString() + ')', sandbox)(data)
  }
  const context = { newPage: async () => page, request: { get: async url => {
    assert.equal(new URL(url).origin, site)
    return { status: () => 200, text: async () => '<meta name="ol-user_id" content="0123456789abcdef01234567">' }
  } } }
  const remote = new OverleafRemote(context, site + '/project/0123456789abcdef01234567')
  return { state, remote }
}

test('native Socket.IO adapter decodes snapshots and verifies a versioned Unicode text update', async () => {
  const { state, remote } = mockSite()
  assert.deepEqual(await remote.connect(), ['main.tex'])
  const before = await remote.read('main.tex')
  assert.equal(before.text, state.text)
  const after = await remote.write('main.tex', '原始文本 😁\n本地新增一行\n', before)
  assert.equal(after.text, '原始文本 😁\n本地新增一行\n')
  assert.equal(after.version, 2)
  assert.equal(state.writes, 1)
})

test('Overleaf connects to its own project and reads back edits', async () => {
  const { remote } = mockSite('https://www.overleaf.com')
  assert.deepEqual(await remote.connect(), ['main.tex'])
  const previous = await remote.read('main.tex')
  const updated = 'Overleaf 中文\n'
  assert.equal((await remote.write('main.tex', updated, previous)).text, updated)
  await remote.close()
})

test('creates a document under its new folder and reuses the server mapping on discovery', async () => {
  const { state, remote } = mockSite()
  const rootId = '1'.repeat(24)
  const folderId = '2'.repeat(24)
  const docId = '3'.repeat(24)
  const root = { _id: rootId, folders: [] }
  const name = 'tables/intro-discrepancy.tex'
  await remote.connect()
  remote.readTree = async () => ({ project: { rootFolder: [root] } })
  remote.context.request.get = async () => ({ ok: () => true, text: async () => '<meta name="ol-csrfToken" content="token">' })
  const posts = []
  remote.context.request.post = async (url, { data }) => {
    posts.push(data)
    if (url.endsWith('/folder')) {
      root.folders.push({ _id: folderId, name: data.name, docs: [] })
      return { ok: () => true, json: async () => ({ _id: folderId }) }
    }
    assert.ok(url.endsWith('/doc'))
    root.folders[0].docs.push({ _id: docId, name: data.name })
    state.text = ''
    state.version = 0
    return { ok: () => true, json: async () => ({ _id: docId }) }
  }
  assert.equal((await remote.createDocument(name, 'new text\n')).text, 'new text\n')
  assert.equal(remote.docs.get(name), docId)
  assert.equal(await remote.createDocument(name, 'different text'), null)
  assert.equal((await remote.read(name)).text, 'new text\n')
  assert.deepEqual(posts, [
    { name: 'tables', parent_folder_id: rootId },
    { name: 'intro-discrepancy.tex', parent_folder_id: folderId }
  ])
  await remote.close()
})

test('adapter detects a changed version before submitting and refuses unsupported document OT', async () => {
  const { state, remote } = mockSite()
  await remote.connect()
  const before = await remote.read('main.tex')
  state.version++
  await assert.rejects(remote.write('main.tex', 'local', before), { code: 'conflict' })
  assert.equal(state.writes, 0)
  state.type = 'history-ot'
  await assert.rejects(remote.read('main.tex'), { code: 'unsupported_ot' })
})

test('queue acknowledgement without matching readback is never reported as success', async () => {
  const { state, remote } = mockSite()
  await remote.connect()
  const before = await remote.read('main.tex')
  state.loseWrite = true
  await assert.rejects(remote.write('main.tex', 'local', before), { code: 'conflict' })
  assert.equal(state.writes, 1)
  assert.equal(state.text, before.text)
})
