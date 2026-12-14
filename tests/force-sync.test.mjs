import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createLocalFs } from '../src/fs-adapter.mjs'
import { applyForceSync, planForceSync } from '../src/force-sync.mjs'

for (const direction of ['push', 'pull']) {
  test(`forced ${direction} reconciles additions, removals, and edits`, async () => {
    const parent = await mkdtemp(path.join(tmpdir(), 'latex-force-test-'))
    const root = path.join(parent, 'paper')
    const fs = createLocalFs()
    const content = new Map([['main.tex', 'remote'], ['remote-only.tex', 'extra']])
    const remote = {
      rootFolderId: 'root',
      docs: new Map([['main.tex', 'main'], ['remote-only.tex', 'old']]),
      folders: new Map([['remote-dir', 'dir']]),
      files: new Map(),
      async read(name) { return { text: content.get(name) } },
      async write(name, value) { content.set(name, value); return this.read(name) },
      async createDocument(name, value) { this.docs.set(name, name); return this.write(name, value) },
      async createFolder(name) { return name },
      async removeFolder(id) { assert.equal(id, 'dir') },
      async removeEntry(kind, id) { assert.equal(kind, 'doc'); assert.equal(id, 'old'); content.delete('remote-only.tex') }
    }
    try {
      await mkdir(path.join(root, 'local-dir'), { recursive: true })
      await writeFile(path.join(root, 'main.tex'), 'local')
      await writeFile(path.join(root, 'local-only.tex'), 'extra')
      const plan = await planForceSync(fs, root, remote, direction)
      assert.deepEqual(plan.operations.map(item => item.action).sort(), ['add', 'add', 'remove', 'remove', 'replace'])
      const recovery = await applyForceSync(fs, root, remote, direction, plan, () => {})
      if (direction === 'push') {
        assert.equal(content.get('main.tex'), 'local')
        assert.ok(remote.folders.has('local-dir'))
        assert.ok(remote.docs.has('local-only.tex'))
        assert.ok(!remote.docs.has('remote-only.tex'))
        assert.deepEqual(recovery, [])
      } else {
        assert.equal(await readFile(path.join(root, 'main.tex'), 'utf8'), 'remote')
        assert.equal(await readFile(path.join(root, 'remote-only.tex'), 'utf8'), 'extra')
        assert.ok((await stat(path.join(root, 'remote-dir'))).isDirectory())
        assert.equal(recovery.length, 2)
        await assert.rejects(stat(path.join(root, 'local-dir')), { code: 'ENOENT' })
      }
      assert.deepEqual((await planForceSync(fs, root, remote, direction)).operations, [])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })
}
