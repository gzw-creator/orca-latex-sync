import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, rename, rm, stat, writeFile, readFile } from 'node:fs/promises'
import { DeletionSync } from '../src/deletion-sync.mjs'
import { projectLifecycle } from '../src/projects.mjs'

async function fixture() {
  const parent = await mkdtemp(path.join(tmpdir(), 'latex-delete-'))
  const root = path.join(parent, 'project')
  const folder = path.join(root, 'chapters')
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'intro.tex'), 'draft')
  const deletions = []
  const remote = {
    owner: true, status: 'active', folders: new Map([['chapters', 'id']]),
    async lifecycle() { return this.status },
    async inspectFolders() { return this.folders },
    async trashProject() { deletions.push('project') },
    async removeFolder(id) { deletions.push(id) }
  }
  const monitor = new DeletionSync(root, remote)
  await monitor.initialize()
  return { parent, root, folder, remote, monitor, deletions }
}

test('local project folder disappearance asks first and only trashes the project after confirmation', async () => {
  const f = await fixture()
  try {
    await rename(f.root, path.join(f.parent, 'moved'))
    await f.monitor.scan()
    assert.equal(f.monitor.pending.side, 'local')
    assert.equal(f.monitor.pending.relative, '')
    assert.deepEqual(f.deletions, [])
    await f.monitor.resolve(f.monitor.pending.id, true)
    assert.deepEqual(f.deletions, ['project'])
  } finally { await rm(f.parent, { recursive: true, force: true }) }
})

test('a trashed remote project can be kept or moved to a recoverable local path', async () => {
  const f = await fixture()
  try {
    f.remote.status = 'unknown'
    await f.monitor.scan()
    assert.equal(f.monitor.pending, null)
    f.remote.status = 'trashed'
    await f.monitor.scan()
    await f.monitor.resolve(f.monitor.pending.id, false)
    assert.ok((await stat(f.root)).isDirectory())
    await f.monitor.scan()
    const result = await f.monitor.resolve(f.monitor.pending.id, true)
    assert.equal(await readFile(path.join(result.recoveryPath, 'chapters', 'intro.tex'), 'utf8'), 'draft')
    await assert.rejects(stat(f.root), { code: 'ENOENT' })
  } finally { await rm(f.parent, { recursive: true, force: true }) }
})

test('folder renames and stale confirmations do not remove the remaining copy', async () => {
  const f = await fixture()
  try {
    f.remote.folders = new Map([['renamed', 'id']])
    await f.monitor.scan()
    assert.equal(f.monitor.pending, null)
    f.remote.folders.clear()
    await f.monitor.scan()
    assert.equal(f.monitor.pending.side, 'remote')
    const { id } = f.monitor.pending
    f.remote.folders.set('chapters', 'id')
    await assert.rejects(f.monitor.resolve(id, true), /could not be verified/)
    assert.ok((await stat(f.folder)).isDirectory())
    await rename(f.folder, path.join(f.root, 'moved'))
    await f.monitor.scan()
    assert.equal(f.monitor.pending.relative, 'chapters')
    await f.monitor.resolve(f.monitor.pending.id, false)
    await f.monitor.scan()
    assert.equal(f.monitor.pending, null)
    assert.deepEqual(f.deletions, [])
  } finally { await rm(f.parent, { recursive: true, force: true }) }
})

test('project lifecycle requires an explicit trash record', async () => {
  const id = 'a'.repeat(24)
  const context = { request: {
    get: async url => url.endsWith('/user/projects')
      ? { ok: () => true, json: async () => ({ projects: [] }) }
      : { ok: () => true, text: async () => '<meta name="ol-csrfToken" content="token">' },
    post: async () => ({ ok: () => true, json: async () => ({ projects: [], totalSize: 0 }) })
  } }
  assert.equal(await projectLifecycle(context, 'https://www.overleaf.com', id), 'unknown')
  context.request.post = async () => ({ ok: () => true, json: async () => ({ projects: [{ id, trashed: true }], totalSize: 1 }) })
  assert.equal(await projectLifecycle(context, 'https://www.overleaf.com', id), 'trashed')
})
