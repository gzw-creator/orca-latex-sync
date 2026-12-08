import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { createController } from '../src/worker.mjs'
import { buildProjectZip, importProject, planUpload } from '../src/project-upload.mjs'

const testState = await mkdtemp(path.join(tmpdir(), 'latex-upload-state-'))
process.env.XDG_STATE_HOME = testState
after(() => rm(testState, { recursive: true, force: true }))

test('packages a nonempty SSH directory with nested bibliography files', async () => {
  const root = '/mnt/data/paper'
  const entries = [
    { kind: 'file', name: 'main.tex', path: 'main.tex', size: 4 },
    { kind: 'dir', name: 'refs', children: [
      { kind: 'file', name: 'library.bib', path: 'refs/library.bib', size: 3 }
    ] }
  ]
  const fs = {
    isRemote: true, isAbsolute: path.posix.isAbsolute, resolve: path.posix.resolve,
    lstat: async () => ({ isDirectory: true }),
    listTree: async () => ({ entries }),
    readBinary: async (_root, name) => ({ buffer: Buffer.from(name === 'main.tex' ? 'text' : 'bib') })
  }
  const plan = await planUpload(root, { fs, allowEmpty: true })
  assert.equal(plan.starter, false)
  const archive = unzipSync(await buildProjectZip(plan, { fs }))
  assert.equal(strFromU8(archive['main.tex']), 'text')
  assert.equal(strFromU8(archive['refs/library.bib']), 'bib')
})

test('previews and uploads an existing LaTeX directory and starts syncing it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'latex-import-'))
  const handlers = new Map()
  const settings = {}
  const orca = {
    panels: { handle: (name, handler) => handlers.set(name, handler) },
    settings: {
      get: async () => settings,
      set: async (name, value) => { settings[name] = value },
      onDidChange: () => ({ dispose() {} })
    }
  }
  const id = 'a'.repeat(24)
  const project = { id, name: '论文', url: 'https://latex.cstcloud.cn/project/' + id, accessLevel: 'owner' }
  let uploads = 0
  let imported
  const files = ['main.tex', 'refs/library.bib']
  class Engine {
    async start(expectedDocs) {
      assert.deepEqual(expectedDocs, files)
      this.running = true
    }
    async stop() { this.running = false }
    snapshot() { return { running: this.running, files: {} } }
  }
  const controller = createController(orca, {
    open: async () => ({ context: {}, close: async () => {} }),
    projectsFrom: async () => imported ? [imported] : [],
    renameRemote: async (_context, url, name) => {
      assert.equal(url, project.url)
      assert.equal(name, project.name)
      imported = { ...imported, name }
    },
    Remote: class {
      async connect() { return ['main.tex'] }
      async read() { return { text: '\\documentclass{article}\n', version: 1 } }
      async close() {}
    },
    Engine,
    upload: async (_context, name, archive) => {
      uploads++
      assert.equal(name, project.name)
      const contents = unzipSync(archive)
      assert.deepEqual(Object.keys(contents), files)
      assert.equal(strFromU8(contents['main.tex']), 'Existing manuscript\n')
      assert.equal(strFromU8(contents['refs/library.bib']), '% bibliography\n')
      imported = { ...project, name: 'Name assigned by importer' }
      return project
    }
  })
  const run = (name, input) => handlers.get('project.' + name)(input)
  try {
    await mkdir(path.join(root, 'refs'))
    await writeFile(path.join(root, 'main.tex'), 'Existing manuscript\n')
    await writeFile(path.join(root, 'refs', 'library.bib'), '% bibliography\n')
    await writeFile(path.join(root, 'main.log'), 'build output')
    await controller.bootstrap()
    const preview = await run('uploadPreview', { localDir: root, name: project.name, allowEmpty: true })
    assert.equal(preview.ok, true)
    assert.deepEqual(preview.value.files, files)
    assert.equal(preview.value.starter, false)
    assert.equal(uploads, 0)
    const input = { token: preview.value.token, name: project.name }
    const result = await run('upload', input)
    assert.equal(result.ok, true)
    assert.equal(result.value.project.id, id)
    assert.equal(result.value.project.name, project.name)
    assert.equal(imported.name, project.name)
    assert.equal(result.value.warning, null)
    assert.equal(result.value.app.sync.running, true)
    assert.equal(result.value.app.binding.localDir, root)
    assert.equal(await readFile(path.join(root, 'main.tex'), 'utf8'), 'Existing manuscript\n')
    assert.equal(settings.enabled, true)
    assert.equal((await run('upload', input)).ok, false)
    assert.equal(uploads, 1)
    const rejected = await run('uploadPreview', { localDir: root, name: project.name, allowEmpty: true })
    assert.equal(rejected.ok, false)
    assert.match(rejected.error, /不是空文件夹/)
  } finally {
    await controller.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('ZIP import uses the authenticated project endpoint and never resubmits an uncertain upload', async () => {
  const id = 'c'.repeat(24)
  const zip = Buffer.from('zip')
  let posts = 0
  const response = {
    status: () => 200, ok: () => true,
    text: async () => `<meta name="ol-user_id" content="${id}"><meta name="ol-csrfToken" content="csrf">`
  }
  const context = { request: {
    get: async () => response,
    post: async (url, options) => {
      assert.equal(url, 'https://latex.cstcloud.cn/project/new/upload')
      assert.equal(options.headers['x-csrf-token'], 'csrf')
      assert.equal(options.multipart.qqfile.name, 'Intro.zip')
      assert.equal(options.multipart.qqfile.buffer, zip)
      posts++
      if (posts > 1) throw Error('timeout')
      return { ...response, json: async () => ({ project_id: id }) }
    }
  } }
  assert.equal((await importProject(context, 'Intro', zip)).id, id)
  await assert.rejects(importProject(context, 'Intro', zip), { code: 'upload_uncertain' })
  assert.equal(posts, 2)
})

test('switching sites uses separate sessions and sends the ZIP to the selected site', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'latex-site-'))
  const handlers = new Map()
  const settings = { sessionFile: 'cst-session', overleafSessionFile: 'ol-session' }
  const id = 'b'.repeat(24)
  const cst = 'https://latex.cstcloud.cn'
  const overleaf = 'https://www.overleaf.com'
  const sessions = []
  const controller = createController({
    panels: { handle: (name, handler) => handlers.set(name, handler) },
    settings: { get: async () => settings, set: async (key, value) => { settings[key] = value }, onDidChange: () => ({ dispose() {} }) }
  }, {
    open: async file => {
      sessions.push(file)
      return { context: {}, close: async () => {} }
    },
    projectsFrom: async (_context, origin) => [{ id, name: origin, url: origin + '/project/' + id }],
    upload: async (_context, name, _zip, origin) => {
      assert.equal(origin, overleaf)
      return { id, name, url: origin + '/project/' + id }
    },
    Remote: class {
      async connect() { return ['main.tex'] }
      async read() { return { text: 'main\n', version: 1 } }
      async close() {}
    },
    Engine: class {
      async start() {}
      async stop() {}
      snapshot() { return { running: true, files: {} } }
    }
  })
  try {
    await controller.bootstrap()
    assert.equal((await handlers.get('app.status')()).value.projects[0].name, cst)
    const selected = await handlers.get('site.select')({ site: overleaf })
    assert.equal(selected.value.projects[0].name, overleaf)
    const preview = await handlers.get('project.uploadPreview')({ localDir: root, name: 'Intro', allowEmpty: true })
    const result = await handlers.get('project.upload')({ name: 'Intro', token: preview.value.token })
    assert.equal(result.value.app.binding.projectUrl, overleaf + '/project/' + id)
    assert.deepEqual(sessions, ['cst-session', 'ol-session', 'ol-session', 'ol-session', 'ol-session'])
  } finally {
    await controller.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('a folder created from the picker can start a blank project with a local main.tex', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'latex-empty-'))
  const handlers = new Map()
  const settings = {}
  const id = 'd'.repeat(24)
  let starter
  let imported
  const controller = createController({
    panels: { handle: (name, handler) => handlers.set(name, handler) },
    settings: { get: async () => settings, set: async (key, value) => { settings[key] = value }, onDidChange: () => ({ dispose() {} }) }
  }, {
    open: async () => ({ context: {}, close: async () => {} }),
    projectsFrom: async () => imported ? [imported] : [],
    upload: async (_context, name, zip) => {
      assert.deepEqual(Object.keys(unzipSync(zip)), ['main.tex'])
      starter = strFromU8(unzipSync(zip)['main.tex'])
      imported = { id, name, url: 'https://latex.cstcloud.cn/project/' + id }
      return imported
    },
    Remote: class {
      async connect() { return ['main.tex'] }
      async read() { return { text: starter, version: 1 } }
      async close() {}
    },
    Engine: class {
      async start(files) { assert.deepEqual(files, ['main.tex']) }
      async stop() {}
      snapshot() { return { running: true, files: {} } }
    }
  })
  try {
    await controller.bootstrap()
    const create = handlers.get('directories.create')
    assert.equal((await create({ directory: parent, name: '../outside' })).ok, false)
    const result = await create({ directory: parent, name: 'Draft' })
    const root = result.value.directory
    assert.equal(root, path.join(parent, 'Draft'))
    assert.equal((await create({ directory: parent, name: 'Draft' })).ok, false)
    const preview = await handlers.get('project.uploadPreview')({ localDir: root, allowEmpty: true })
    assert.equal(preview.value.starter, true)
    const created = await handlers.get('project.upload')({ token: preview.value.token, name: 'Draft' })
    assert.equal(created.value.warning, null)
    assert.match(await readFile(path.join(root, 'main.tex'), 'utf8'), /documentclass/)
    assert.equal(settings.enabled, true)
  } finally {
    await controller.dispose()
    await rm(parent, { recursive: true, force: true })
  }
})
