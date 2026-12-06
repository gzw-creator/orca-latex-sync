import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises'
import { bindingStateFile, rememberBinding } from '../src/binding-history.mjs'
import { createController } from '../src/worker.mjs'
import { savePrivate, SITE, OVERLEAF } from '../src/session.mjs'

test('recovers prior bindings, switches without pulling, and retains the sync setting', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'latex-history-'))
  process.env.XDG_STATE_HOME = path.join(parent, 'state')
  const first = { id: 'a'.repeat(24), name: 'First', url: SITE + '/project/' + 'a'.repeat(24) }
  const second = { id: 'b'.repeat(24), name: 'Second', url: SITE + '/project/' + 'b'.repeat(24) }
  const other = { id: 'c'.repeat(24), name: 'Overleaf project', url: OVERLEAF + '/project/' + 'c'.repeat(24) }
  const firstFolder = path.join(parent, 'first')
  const secondFolder = path.join(parent, 'second')
  const settings = { localDir: firstFolder, projectUrl: first.url, enabled: false }
  const requests = new Map()
  const starts = []
  let failNextStart = false
  const controller = createController({
    panels: { handle: (name, handler) => requests.set(name, handler) },
    settings: { get: async () => ({ ...settings }), set: async (key, value) => { settings[key] = value }, onDidChange: () => ({ dispose() {} }) }
  }, {
    open: async () => ({ context: {}, close: async () => {} }),
    projectsFrom: async (_, site) => site === SITE ? [first, second] : [other],
    Remote: class {},
    Engine: class {
      constructor({ root }) { this.root = root }
      async start() {
        if (failNextStart) { failNextStart = false; throw Error('Offline') }
        starts.push(this.root)
      }
      async stop() {}
      snapshot() { return { running: true, files: {} } }
    },
    pull: async () => assert.fail('Switching history must not perform a Pull')
  })
  try {
    await mkdir(firstFolder)
    await mkdir(secondFolder)
    await savePrivate(bindingStateFile(second.url, secondFolder), { root: secondFolder, baseline: {} })
    await rememberBinding(other, firstFolder)
    await controller.bootstrap()
    const history = async () => (await requests.get('binding.history')()).value
    const use = async entry => requests.get('binding.useHistory')({ id: entry.id })
    const entries = await history()
    assert.deepEqual(entries.map(entry => entry.name).sort(), ['First', 'Second'])
    assert.equal(entries.find(entry => entry.name === 'First').current, true)
    const secondEntry = entries.find(entry => entry.name === 'Second')
    const switched = await use(secondEntry)
    assert.equal(switched.value.binding.localDir, secondFolder)
    assert.equal(settings.enabled, false)
    assert.deepEqual(starts, [])
    await requests.get('sync.start')()
    const firstEntry = (await history()).find(entry => entry.name === 'First')
    failNextStart = true
    assert.equal((await use(firstEntry)).ok, false)
    assert.equal(settings.localDir, secondFolder)
    assert.equal(settings.enabled, true)
    assert.equal((await use(firstEntry)).value.binding.localDir, firstFolder)
    assert.equal(settings.enabled, true)
    await rmdir(secondFolder)
    assert.equal((await history()).find(entry => entry.name === 'Second').reason, 'folder')
    assert.equal((await use(secondEntry)).ok, false)
  } finally {
    await controller.dispose()
    await rm(parent, { recursive: true, force: true })
  }
})
