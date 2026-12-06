import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createController } from '../src/worker.mjs'
import { renameProject } from '../src/projects.mjs'
import { savePrivate } from '../src/session.mjs'

test('renames the linked folder, carries over the baseline, and resumes only if enabled', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'latex-rename-'))
  const oldStateHome = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(parent, 'state')
  const source = path.join(parent, 'Original')
  const project = { id: 'a'.repeat(24), name: 'Original', url: 'https://latex.cstcloud.cn/project/' + 'a'.repeat(24) }
  const settings = { localDir: source, projectUrl: project.url, enabled: true }
  const handlers = new Map()
  const runs = []
  const remoteCalls = []
  let rejected = false
  let stopped = false
  const controller = createController({
    panels: { handle: (name, handler) => handlers.set(name, handler) },
    settings: { get: async () => ({ ...settings }), set: async (key, value) => { settings[key] = value }, onDidChange: () => ({ dispose() {} }) }
  }, {
    open: async () => ({ context: {}, close: async () => {} }),
    projectsFrom: async () => [{ ...project }],
    Remote: class {},
    Engine: class {
      constructor(options) { this.options = options }
      async start() { runs.push(this.options); stopped = false }
      async stop() { stopped = true }
      snapshot() { return { running: !stopped, files: {} } }
    },
    renameRemote: async (_context, url, name) => {
      assert.equal(stopped, true)
      assert.equal(url, project.url)
      assert.equal((await stat(path.join(parent, name))).isDirectory(), true)
      remoteCalls.push(name)
      if (rejected) throw Object.assign(Error('Only the project owner can rename it.'), { code: 'rename_rejected' })
      project.name = name
    }
  })
  try {
    await mkdir(source)
    await writeFile(path.join(source, 'main.tex'), 'local draft')
    await controller.bootstrap()
    await savePrivate(runs[0].stateFile, { root: source, baseline: { 'main.tex': 'saved-hash' } })
    const run = name => handlers.get('project.renameBound')({ projectUrl: project.url, localDir: settings.localDir, name })
    await mkdir(path.join(parent, 'Occupied'))
    assert.equal((await run('Occupied')).ok, false)
    assert.deepEqual(remoteCalls, [])
    const success = await run('Renamed')
    assert.equal(success.ok, true)
    assert.equal(success.value.app.projects[0].name, 'Renamed')
    assert.equal(success.value.app.sync.running, true)
    const renamed = path.join(parent, 'Renamed')
    assert.equal(settings.localDir, renamed)
    assert.equal(await readFile(path.join(renamed, 'main.tex'), 'utf8'), 'local draft')
    assert.deepEqual(JSON.parse(await readFile(runs[1].stateFile, 'utf8')), { root: renamed, baseline: { 'main.tex': 'saved-hash' } })
    rejected = true
    assert.equal((await run('Rejected')).ok, false)
    assert.equal(settings.localDir, renamed)
    assert.equal(settings.enabled, true)
    await assert.rejects(stat(path.join(parent, 'Rejected')), { code: 'ENOENT' })
    await handlers.get('sync.stop')()
    rejected = false
    const idle = await run('Paused')
    assert.equal(idle.value.app.sync.running, false)
    assert.equal(settings.enabled, false)
  } finally {
    await controller.dispose()
    if (oldStateHome === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = oldStateHome
    await rm(parent, { recursive: true, force: true })
  }
})

test('renaming uses the project host, CSRF token and provider request field', async () => {
  const url = 'https://www.overleaf.com/project/' + 'b'.repeat(24)
  await renameProject({ request: {
    get: async page => {
      assert.equal(page, 'https://www.overleaf.com/project')
      return { ok: () => true, text: async () => '<meta name="ol-csrfToken" content="token">' }
    },
    post: async (target, options) => {
      assert.equal(target, url + '/rename')
      assert.deepEqual(options.data, { newProjectName: 'Draft' })
      assert.equal(options.headers['x-csrf-token'], 'token')
      return { status: () => 200 }
    }
  } }, url, 'Draft')
})

test('remote project rename detected on refresh or during sync renames the local linked folder', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'latex-remote-rename-'))
  const oldStateHome = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(parent, 'state')
  const original = path.join(parent, 'OldPaper')
  const renamed = path.join(parent, 'NewPaper')
  await mkdir(original)
  await writeFile(path.join(original, 'main.tex'), 'hello\n')
  const id = 'c'.repeat(24)
  const url = 'https://latex.cstcloud.cn/project/' + id
  let remoteName = 'OldPaper'
  const handlers = new Map()
  const settings = { projectUrl: url, localDir: original, enabled: true }
  const orca = {
    panels: { handle: (name, fn) => handlers.set(name, fn) },
    settings: {
      get: async name => name ? settings[name] : { ...settings },
      set: async (name, value) => { settings[name] = value },
      onDidChange: () => ({ dispose() {} })
    }
  }
  const listeners = new Map()
  class Engine {
    on(event, fn) { listeners.set(event, fn) }
    async start() { this.running = true }
    async stop() { this.running = false }
    snapshot() { return { running: Boolean(this.running), files: {}, progress: null } }
  }
  const controller = createController(orca, {
    open: async () => ({ context: {}, close: async () => {} }),
    projectsFrom: async () => [{ id, name: remoteName, url }],
    Remote: class { async close() {} },
    Engine
  })
  try {
    await controller.bootstrap()
    assert.equal(settings.localDir, original)

    remoteName = 'NewPaper'
    listeners.get('remoteRename')({ from: 'OldPaper', to: 'NewPaper' })
    const status = await handlers.get('projects.refresh')()
    assert.equal(status.ok, true)
    assert.equal(settings.localDir, renamed)
    assert.equal(status.value.projects[0].name, 'NewPaper')
    assert.equal((await stat(renamed)).isDirectory(), true)
    await assert.rejects(stat(original), { code: 'ENOENT' })
  } finally {
    await controller.dispose()
    if (oldStateHome === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = oldStateHome
    await rm(parent, { recursive: true, force: true })
  }
})
