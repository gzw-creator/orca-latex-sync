import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { flattenTree, flattenFiles } from '../src/remote.mjs'
import { initializeLocal } from '../src/sync.mjs'
import { createController } from '../src/worker.mjs'
import { SITE } from '../src/session.mjs'

const id = '0123456789abcdef01234567'
const projectRow = { id, name: 'Thesis', url: `${SITE}/project/${id}` }

test('flattenTree and flattenFiles map tex/bib/cls/sty docs and pdf/image binary fileRefs', () => {
  const rootId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
  const figId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
  const pdfId = 'cccccccccccccccccccccccc'
  const pngId = 'dddddddddddddddddddddddd'
  const project = {
    rootFolder: [{
      _id: rootId,
      docs: [
        { _id: '1', name: 'main.tex' },
        { _id: '2', name: 'refs.bib' },
        { _id: '3', name: 'thesis.cls' },
        { _id: '4', name: 'macros.sty' }
      ],
      fileRefs: [{ _id: pdfId, name: 'diagram.pdf' }],
      folders: [{
        _id: figId,
        name: 'figures',
        docs: [],
        fileRefs: [{ _id: pngId, name: 'plot.png' }]
      }]
    }]
  }
  const docs = flattenTree(project)
  assert.deepEqual([...docs.keys()], ['main.tex', 'refs.bib', 'thesis.cls', 'macros.sty'])
  const files = flattenFiles(project)
  assert.deepEqual([...files.entries()], [
    ['diagram.pdf', { id: pdfId, folderId: rootId, name: 'diagram.pdf' }],
    ['figures/plot.png', { id: pngId, folderId: figId, name: 'plot.png' }]
  ])
})

test('pull and upload cover tex, bib, cls and pdf files with unified progress counts', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'latex-filetypes-test-'))
  try {
    const remoteDocs = new Map([
      ['main.tex', { text: 'remote tex\n', version: 1 }],
      ['refs.bib', { text: '@article{a}\n', version: 1 }],
      ['style.cls', { text: '\\ProvidesClass{style}\n', version: 1 }]
    ])
    const remoteBin = new Map([
      ['figures/chart.pdf', Buffer.from('%PDF-1.4\nremote\n')]
    ])
    const writtenBins = new Map()
    const progressEvents = []

    const pullRemote = {
      docs: new Map([...remoteDocs.keys()].map((k, i) => [k, String(i + 1)])),
      files: new Map([['figures/chart.pdf', { id: 'c'.repeat(24), folderId: 'b'.repeat(24), name: 'chart.pdf' }]]),
      async connect() { return [...this.docs.keys()] },
      async read(name) { return { ...remoteDocs.get(name) } },
      async readFile(name) { return remoteBin.get(name) }
    }
    const pulled = await initializeLocal(pullRemote, dir, {
      overwrite: true,
      onProgress: event => progressEvents.push(event)
    })
    assert.deepEqual(pulled, ['main.tex', 'refs.bib', 'style.cls', 'figures/chart.pdf'])
    assert.equal(await readFile(path.join(dir, 'refs.bib'), 'utf8'), '@article{a}\n')
    assert.equal(await readFile(path.join(dir, 'style.cls'), 'utf8'), '\\ProvidesClass{style}\n')
    assert.deepEqual(await readFile(path.join(dir, 'figures', 'chart.pdf')), Buffer.from('%PDF-1.4\nremote\n'))
    assert.equal(progressEvents.at(-1).total, 4)
    assert.equal(progressEvents.at(-1).completed, 4)

    // Uploading to a non-empty remote project must be rejected; uploading to an empty remote project succeeds
    await writeFile(path.join(dir, 'refs.bib'), '@article{b}\n')
    await writeFile(path.join(dir, 'style.cls'), '\\ProvidesClass{style-v2}\n')
    const newPdf = Buffer.from('%PDF-1.4\nlocal-updated\n')
    await mkdir(path.join(dir, 'figures'), { recursive: true })
    await writeFile(path.join(dir, 'figures', 'chart.pdf'), newPdf)

    const handlers = new Map()
    const settings = { enabled: false }
    const orca = {
      panels: { handle: (name, fn) => handlers.set(name, fn) },
      settings: {
        get: async name => name ? settings[name] : { ...settings },
        set: async (name, value) => { settings[name] = value },
        onDidChange: () => ({ dispose() {} })
      }
    }
    let remoteEmpty = false
    const uploadedFiles = new Map()
    const createdFolders = []
    class Remote {
      constructor() {
        this.rootFolderId = 'a'.repeat(24)
        this.isEmpty = remoteEmpty
        this.docs = remoteEmpty ? new Map() : new Map([['main.tex', '1']])
        this.files = new Map()
        this.folders = new Map()
      }
      async connect() { return [...this.docs.keys()] }
      async createFolder(name, parentId) { createdFolders.push({ name, parentId }); return 'b'.repeat(24) }
      async uploadFileToFolder(folderId, filename, buffer) { uploadedFiles.set(`${folderId}/${filename}`, buffer); return { success: true } }
      async close() {}
    }
    class Engine {
      async start() {}
      async stop() {}
      snapshot() { return { running: true, files: {}, progress: null } }
    }
    const controller = createController(orca, {
      Remote,
      Engine,
      open: async () => ({ context: {}, close: async () => {} }),
      projectsFrom: async () => [projectRow]
    })
    try {
      await controller.bootstrap()
      // Non-empty local dir must be rejected for Pull and New
      const pullRejected = await handlers.get('project.bind')({ projectId: id, localDir: dir, overwrite: true })
      assert.equal(pullRejected.ok, false)
      assert.match(pullRejected.error, /不是空文件夹/)

      const createRejected = await handlers.get('project.uploadPreview')({ localDir: dir, name: 'Fresh', allowEmpty: true })
      assert.equal(createRejected.ok, false)
      assert.match(createRejected.error, /不是空文件夹/)

      // Link works for existing non-empty local + remote without overwriting
      const linked = await handlers.get('project.link')({ projectId: id, localDir: dir, startSync: false })
      assert.equal(linked.ok, true)
      assert.equal(settings.projectUrl, projectRow.url)
      assert.equal(settings.localDir, dir)
    } finally { await controller.dispose() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('project.files, project.openFile, and manual project deletion work end-to-end', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'latex-tree-delete-'))
  const dir = path.join(parent, 'new_test')
  try {
    await mkdir(path.join(dir, 'chapters'), { recursive: true })
    await writeFile(path.join(dir, 'main.tex'), '\\documentclass{article}\n')
    await writeFile(path.join(dir, 'chapters', 'intro.tex'), 'hello\n')
    await writeFile(path.join(dir, 'refs.bib'), '@article{x}\n')

    const handlers = new Map()
    const settings = { enabled: false, projectUrl: projectRow.url, localDir: dir }
    const openedCalls = []
    let trashed = false
    const orca = {
      host: {
        has: method => ['editor.open', 'workspace.list'].includes(method),
        call: async (method, params) => {
          if (method === 'workspace.readContext') return { workspaceId: 'ws-1' }
          if (method === 'workspace.list') return { workspaces: [{ id: 'ws-1', path: parent }] }
          if (method === 'editor.open') { openedCalls.push(params); return { opened: true } }
          throw Error('unexpected: ' + method)
        }
      },
      panels: { handle: (name, fn) => handlers.set(name, fn) },
      settings: {
        get: async name => name ? settings[name] : { ...settings },
        set: async (name, value) => { settings[name] = value },
        onDidChange: () => ({ dispose() {} })
      }
    }
    class Remote {
      async trashProject() { trashed = true }
      async close() {}
    }
    const controller = createController(orca, {
      Remote,
      open: async () => ({ context: {}, close: async () => {} }),
      projectsFrom: async () => [projectRow]
    })
    try {
      await controller.bootstrap()
      const tree = await handlers.get('project.files')()
      assert.equal(tree.ok, true)
      assert.deepEqual(tree.value.entries.map(e => `${e.kind}:${e.name}`), ['dir:chapters', 'file:main.tex', 'file:refs.bib'])
      assert.deepEqual(tree.value.entries[0].children.map(e => e.path), ['chapters/intro.tex'])

      const opened = await handlers.get('project.openFile')({ path: 'chapters/intro.tex' })
      assert.equal(opened.ok, true)
      assert.equal(opened.value.opened, 'host')
      assert.equal(openedCalls.length, 1)
      assert.equal(openedCalls[0].workspaceId, 'ws-1')
      assert.equal(openedCalls[0].path, 'new_test/chapters/intro.tex')

      const saved = await handlers.get('project.saveFile')({ path: 'chapters/intro.tex', content: 'updated\n' })
      assert.equal(saved.ok, true)
      assert.equal(await readFile(path.join(dir, 'chapters', 'intro.tex'), 'utf8'), 'updated\n')

      const del = await handlers.get('project.deleteLocal')({ projectUrl: projectRow.url, localDir: dir })
      assert.equal(del.ok, true)
      assert.equal(del.value.deletion.manual, true)
      assert.equal(await readFile(path.join(del.value.recoveryPath, 'main.tex'), 'utf8'), '\\documentclass{article}\n')

      const resolved = await handlers.get('project.resolveManualDeletion')({ id: del.value.deletion.id, decision: 'remove' })
      assert.equal(resolved.ok, true)
      assert.equal(resolved.value.removed, true)
      assert.equal(trashed, true)
      assert.equal(settings.projectUrl, '')
      assert.equal(settings.localDir, '')
    } finally { await controller.dispose() }
  } finally { await rm(parent, { recursive: true, force: true }) }
})
