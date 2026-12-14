import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, readFile, rm, symlink, stat } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { SyncEngine, hash, localPath, initializeLocal, readLocal } from '../src/sync.mjs'
import { textPatch } from '../src/ot.mjs'
import { SyncError, flattenTree } from '../src/remote.mjs'
import { projectId, savePrivate, readSession } from '../src/session.mjs'

class FakeRemote {
  constructor(text = 'original\n') { this.docs = new Map([['main.tex', 'doc1']]); this.text = text; this.version = 0; this.writes = 0 }
  async connect() { return [...this.docs.keys()] }
  async read(name) { if (!this.docs.has(name)) throw new SyncError('unmapped_file', '未知文档'); return { text: this.text, version: this.version } }
  async write(name, text, expected) {
    assert.equal(expected.text, this.text)
    assert.equal(expected.version, this.version)
    this.writes++
    if (this.failWrite) throw new SyncError('uncertain', '写入未确认')
    this.text = text; this.version++
    return this.read(name)
  }
  async close() {}
}

async function fixture(options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'latex-sync-test-'))
  const root = path.join(dir, 'local')
  const remote = new FakeRemote()
  await initializeLocal(remote, root)
  const engine = new SyncEngine({ root, remote, stateFile: path.join(dir, 'state.json'), debounceMs: 60, ...options })
  await engine.start()
  return { dir, root, remote, engine, close: async () => { await engine.stop(); await rm(dir, { recursive: true }) } }
}
async function until(check) {
  const end = Date.now() + 5000
  while (Date.now() < end) { if (await check()) return; await new Promise(r => setTimeout(r, 30)) }
  throw Error('Timed out waiting for filesystem sync')
}

test('uploads an offline PDF and a new image, then syncs verified PDF edits', async () => {
  const f = await fixture()
  try {
    await f.engine.stop()
    const assets = new Map()
    f.remote.files = new Map()
    f.remote.readFile = async name => assets.get(name)
    f.remote.syncFile = async (name, buffer, expected) => {
      assert.deepEqual(expected, assets.get(name))
      assets.set(name, buffer)
      f.remote.files.set(name, {})
      return buffer
    }
    const pdf = path.join(f.root, 'figure.pdf')
    await writeFile(pdf, 'first PDF')
    await f.engine.start()
    assert.equal(assets.get('figure.pdf')?.toString(), 'first PDF')
    await writeFile(path.join(f.root, 'diagram.png'), Buffer.from([137, 80, 78, 71]))
    await until(() => f.engine.snapshot().files['diagram.png']?.state === 'synced')
    assert.deepEqual(assets.get('diagram.png'), Buffer.from([137, 80, 78, 71]))
    await writeFile(pdf, 'updated PDF')
    await until(() => assets.get('figure.pdf')?.toString() === 'updated PDF' &&
      f.engine.snapshot().files['figure.pdf']?.state === 'synced')
    const { baseline } = JSON.parse(await readFile(f.engine.stateFile, 'utf8'))
    assert.equal(baseline['figure.pdf'], hash('updated PDF'))
  } finally { await f.close() }
})

test('uploads new nested documents both at startup and on add, then persists verified baselines', async () => {
  const f = await fixture()
  try {
    const offline = 'tables/example.tex'
    const online = 'tables/revised.tex'
    const created = new Map()
    const read = f.remote.read.bind(f.remote)
    f.remote.read = async name => created.get(name) ?? read(name)
    f.remote.createDocument = async (name, text) => {
      assert.ok(!f.remote.docs.has(name))
      const document = { text, version: 1 }
      created.set(name, document)
      f.remote.docs.set(name, name)
      return document
    }
    await f.engine.stop()
    await mkdir(path.join(f.root, 'tables'))
    await writeFile(path.join(f.root, offline), 'offline\r\n')
    await writeFile(path.join(f.root, 'main.log'), 'build output')
    await f.engine.start()
    assert.equal(created.get(offline)?.text, 'offline\n')
    await writeFile(path.join(f.root, online), 'online\n')
    await until(() => f.engine.snapshot().files[online]?.state === 'synced')
    assert.deepEqual([...created.keys()], [offline, online])
    const { baseline } = JSON.parse(await readFile(f.engine.stateFile, 'utf8'))
    assert.equal(baseline[offline], hash('offline\n'))
    assert.equal(baseline[online], hash('online\n'))
    await f.engine.stop()
    await f.engine.start()
    assert.deepEqual([...created.keys()], [offline, online])
  } finally { await f.close() }
})

test('real filesystem saves are debounced, pushed once and acknowledged by remote readback', async () => {
  const f = await fixture()
  try {
    await writeFile(path.join(f.root, 'main.tex'), 'first save\n')
    await writeFile(path.join(f.root, 'main.tex'), '第二次保存 😀\n')
    await until(() => f.remote.text === '第二次保存 😀\n' && f.engine.snapshot().files['main.tex'].state === 'synced')
    assert.equal(f.remote.writes, 1)
    assert.equal(f.engine.snapshot().files['main.tex'].state, 'synced')
    await writeFile(path.join(f.root, 'notes.txt'), 'not synced')
    await new Promise(r => setTimeout(r, 250))
    assert.equal(f.remote.writes, 1)
  } finally { await f.close() }
})

test('independent changes on both sides pause the file without overwriting either side', async () => {
  const f = await fixture()
  try {
    f.remote.text = 'remote edit\n'; f.remote.version++
    await writeFile(path.join(f.root, 'main.tex'), 'local edit\n')
    await until(() => f.engine.snapshot().files['main.tex'].state === 'conflict')
    assert.equal(f.remote.text, 'remote edit\n')
    assert.equal(await readFile(path.join(f.root, 'main.tex'), 'utf8'), 'local edit\n')
    assert.equal(f.remote.writes, 0)
    await writeFile(path.join(f.root, 'main.tex'), 'another save\n')
    await new Promise(r => setTimeout(r, 400))
    assert.equal(f.remote.writes, 0)
    await writeFile(path.join(f.root, 'main.tex'), f.remote.text)
    await until(() => f.engine.snapshot().files['main.tex'].state === 'synced')
    assert.equal(f.remote.writes, 0)
  } finally { await f.close() }
})

test('remote-only edits are pulled without echoing them back and later local saves still push', async () => {
  const f = await fixture({ pollMs: 100 })
  try {
    const file = path.join(f.root, 'main.tex')
    await writeFile(file, 'original\r\n')
    f.remote.text = '远端修改 😀\n'
    f.remote.version++
    await until(async () => await readFile(file, 'utf8').catch(() => '') === '远端修改 😀\r\n'
      && f.engine.snapshot().files['main.tex'].state === 'synced')
    assert.equal(f.remote.writes, 0)
    await writeFile(file, '本地接着编辑\r\n')
    await until(() => f.remote.text === '本地接着编辑\n')
    assert.equal(f.remote.writes, 1)
  } finally { await f.close() }
})

test('restart pulls a remote edit made while stopped and preserves a local deletion', async () => {
  const f = await fixture({ pollMs: 100 })
  try {
    const file = path.join(f.root, 'main.tex')
    await f.engine.stop()
    f.remote.text = 'offline remote edit\n'
    f.remote.version++
    await f.engine.start()
    assert.equal(await readFile(file, 'utf8'), f.remote.text)
    await rm(file)
    f.remote.text = 'second remote edit\n'
    f.remote.version++
    await until(() => ['local_deleted', 'missing_local'].includes(f.engine.snapshot().files['main.tex'].state))
    await assert.rejects(readFile(file), { code: 'ENOENT' })
    assert.equal(f.remote.writes, 0)
  } finally { await f.close() }
})

test('uncertain acknowledgement is not automatically retried on the next save', async () => {
  const f = await fixture()
  try {
    f.remote.failWrite = true
    await writeFile(path.join(f.root, 'main.tex'), 'pending write\n')
    await until(() => f.engine.snapshot().files['main.tex'].state === 'uncertain')
    await writeFile(path.join(f.root, 'main.tex'), 'second write\n')
    await new Promise(r => setTimeout(r, 400))
    assert.equal(f.remote.writes, 1)
  } finally { await f.close() }
})

test('offline local edit resumes only when saved remote baseline is unchanged', async () => {
  const f = await fixture()
  try {
    await f.engine.stop()
    await writeFile(path.join(f.root, 'main.tex'), 'offline save\n')
    await f.engine.start()
    await until(() => f.remote.text === 'offline save\n')
    assert.equal(f.remote.writes, 1)
  } finally { await f.close() }
})

test('initial pull never overwrites an existing local document; paths and symlinks are rejected', async () => {
  const f = await fixture()
  try {
    await assert.rejects(initializeLocal(f.remote, f.root), { code: 'EEXIST' })
    assert.equal(await readFile(path.join(f.root, 'main.tex'), 'utf8'), 'original\n')
    for (const name of ['../secret.tex', '/etc/x.tex', 'a/../b.tex', 'a\\b.tex']) assert.throws(() => localPath(f.root, name), { code: 'invalid_path' })
    await symlink(path.join(f.root, 'main.tex'), path.join(f.root, 'link.tex'))
    await assert.rejects(readLocal(f.root, 'link.tex'), { code: 'symlink' })
  } finally { await f.close() }
})

test('text OT patches preserve Unicode and unchanged regions', () => {
  const apply = (text, op) => op.reduce((text, part) => {
    if ('d' in part) { assert.equal(text.slice(part.p, part.p + part.d.length), part.d); return text.slice(0, part.p) + text.slice(part.p + part.d.length) }
    return text.slice(0, part.p) + part.i + text.slice(part.p)
  }, text)
  const strings = ['', 'a', 'abc', '\\section{标题}\n', '😀', '😁x', 'a😀b', 'a😁b', '中文\n第二行']
  for (const before of strings) for (const after of strings) {
    const op = textPatch(before, after)
    assert.equal(apply(before, op), after)
    for (const part of op) assert.equal((part.i || part.d).isWellFormed(), true)
  }
})

test('session files are private and binding rejects other origins and token URLs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'latex-session-test-'))
  try {
    const file = path.join(dir, 'session.json')
    await savePrivate(file, { cookies: [], origins: [] })
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.deepEqual(await readSession(file), { cookies: [], origins: [] })
    assert.equal(projectId('https://latex.cstcloud.cn/project/0123456789abcdef01234567'), '0123456789abcdef01234567')
    for (const url of ['http://latex.cstcloud.cn/project/0123456789abcdef01234567', 'https://evil.test/project/0123456789abcdef01234567', 'https://latex.cstcloud.cn/project/0123456789abcdef01234567?token=secret']) assert.throws(() => projectId(url))
  } finally { await rm(dir, { recursive: true }) }
})

test('remote file tree maps nested TeX documents without treating attachments as docs', () => {
  const docs = flattenTree({ rootFolder: [{ docs: [{ _id: '1', name: 'main.tex' }], fileRefs: [{ _id: 'x', name: 'image.png' }], folders: [{ name: 'sections', docs: [{ _id: '2', name: 'intro.tex' }] }] }] })
  assert.deepEqual([...docs], [['main.tex', '1'], ['sections/intro.tex', '2']])
})

test('explicit Pull replaces local text with the remote version', async () => {
  const f = await fixture()
  try {
    await f.engine.stop()
    const file = path.join(f.root, 'main.tex')
    await writeFile(file, 'local draft\n')
    f.remote.text = 'remote draft\n'
    await initializeLocal(f.remote, f.root, { overwrite: true })
    assert.equal(await readFile(file, 'utf8'), 'remote draft\n')
    assert.equal(f.remote.writes, 0)
  } finally { await f.close() }
})
