import { readFile, mkdir, writeFile, lstat, mkdtemp, rename, link, rm } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import chokidar from 'chokidar'
import { savePrivate } from './session.mjs'
import { SyncError } from './remote.mjs'
import { DeletionSync } from './deletion-sync.mjs'

export const hash = text => createHash('sha256').update(text).digest('hex')
export function localPath(root, relative) {
  if (!relative || relative.includes('\\') || relative.split('/').some(p => !p || p === '.' || p === '..') || path.isAbsolute(relative)) throw new SyncError('invalid_path', '远端文件路径无效。')
  const file = path.resolve(root, relative)
  if (!file.startsWith(path.resolve(root) + path.sep)) throw new SyncError('invalid_path', '文件不能位于绑定目录外。')
  return file
}

async function readLocalSnapshot(root, relative) {
  const file = localPath(root, relative)
  let current = path.resolve(root)
  for (const part of relative.split('/')) {
    current = path.join(current, part)
    if ((await lstat(current)).isSymbolicLink()) throw new SyncError('symlink', '不跟随稿件目录中的符号链接。')
  }
  const info = await lstat(file)
  if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new SyncError('invalid_file', '仅同步不超过 2 MiB 的普通 TeX 文件。')
  const raw = await readFile(file)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/\r\n/g, '\n')
  return { file, text, raw, mode: info.mode }
}

export async function readLocal(root, relative) {
  return (await readLocalSnapshot(root, relative)).text
}

export async function readLocalBinary(root, relative) {
  const file = localPath(root, relative)
  let current = path.resolve(root)
  for (const part of relative.split('/')) {
    current = path.join(current, part)
    if ((await lstat(current)).isSymbolicLink()) throw new SyncError('symlink', '不跟随稿件目录中的符号链接。')
  }
  const info = await lstat(file)
  if (!info.isFile() || info.size > 50 * 1024 * 1024) throw new SyncError('invalid_file', '仅支持不超过 50 MiB 的普通文件。')
  const buffer = await readFile(file)
  return { file, buffer, mode: info.mode }
}

async function replaceLocalBinary(root, relative, expected, buffer) {
  const { file } = expected
  const staging = await mkdtemp(path.join(path.dirname(file), '.latex-sync-'))
  const original = path.join(staging, 'original')
  const replacement = path.join(staging, 'replacement')
  let preserve = false
  try {
    await writeFile(replacement, buffer, { mode: expected.mode & 0o777, flag: 'wx' })
    const latest = await readLocalBinary(root, relative)
    if (!latest.buffer.equals(expected.buffer)) throw new SyncError('conflict', '拉取期间本地文件也发生修改，已暂停同步。')
    await rename(file, original)
    try {
      await link(replacement, file)
    } catch (error) {
      try { await link(original, file) }
      catch {
        preserve = true
        throw new SyncError('uncertain', `无法恢复本地文件。原文件保留在 ${original}，请手动恢复。`)
      }
      throw error
    }
  } finally {
    if (!preserve) await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

async function replaceLocal(root, relative, expected, text) {
  const { file } = expected
  const staging = await mkdtemp(path.join(path.dirname(file), '.latex-sync-'))
  const original = path.join(staging, 'original')
  const replacement = path.join(staging, 'replacement')
  let preserve = false
  try {
    const content = expected.raw.includes(Buffer.from('\r\n')) ? text.replace(/\n/g, '\r\n') : text
    if (Buffer.byteLength(content) > 2 * 1024 * 1024) throw new SyncError('invalid_file', '远端 TeX 文件超过 2 MiB。')
    await writeFile(replacement, content, { encoding: 'utf8', mode: expected.mode & 0o777, flag: 'wx' })
    const latest = await readLocalSnapshot(root, relative)
    if (!latest.raw.equals(expected.raw)) throw new SyncError('conflict', '拉取期间本地文件也发生修改，已暂停同步。')
    await rename(file, original)
    try {
      const info = await lstat(original)
      if (!info.isFile() || !(await readFile(original)).equals(expected.raw)) {
        throw new SyncError('conflict', '拉取期间本地文件也发生修改，已暂停同步。')
      }
      // Publish exclusively so an editor that saves into the gap keeps its file.
      await link(replacement, file)
    } catch (error) {
      try {
        await link(original, file)
      } catch (restore) {
        preserve = true
        if (restore.code === 'EEXIST') throw new SyncError('conflict', `拉取期间本地文件被重新保存。原文件保留在 ${original}，请核对后重启同步。`)
        throw new SyncError('uncertain', `无法恢复本地文件。原文件保留在 ${original}，请手动恢复。`)
      }
      throw error
    }
  } finally {
    if (!preserve) await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

export async function initializeLocal(remote, root, { skipExisting = false, overwrite = false, onProgress } = {}) {
  await mkdir(root, { recursive: true })
  onProgress?.({ phase: 'connecting', completed: 0, total: 0, detail: null })
  const names = await remote.connect()
  const binaryNames = remote.files instanceof Map && typeof remote.readFile === 'function' ? [...remote.files.keys()] : []
  const total = names.length + binaryNames.length
  let completed = 0
  onProgress?.({ phase: 'pulling', completed, total, detail: names[0] || binaryNames[0] || null })
  for (const name of names) {
    onProgress?.({ phase: 'pulling', completed, total, detail: name })
    const target = localPath(root, name)
    if (overwrite) {
      let local
      try { local = await readLocalSnapshot(root, name) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (local) {
        const content = await remote.read(name)
        if (local.text !== content.text) await replaceLocal(root, name, local, content.text)
        completed++
        onProgress?.({ phase: 'pulling', completed, total, detail: name })
        continue
      }
    }
    if (skipExisting) {
      try {
        const info = await lstat(target)
        if (info.isSymbolicLink() || !info.isFile()) throw new SyncError('invalid_file', '绑定目录存在非普通文件，未覆盖。')
        completed++
        onProgress?.({ phase: 'pulling', completed, total, detail: name })
        continue
      } catch (e) { if (e.code !== 'ENOENT') throw e }
    }
    // Never overwrite a local file, including when setup is interrupted and rerun.
    const content = await remote.read(name)
    let parent = path.resolve(root)
    for (const part of name.split('/').slice(0, -1)) {
      parent = path.join(parent, part)
      await mkdir(parent, { recursive: true })
      if ((await lstat(parent)).isSymbolicLink()) throw new SyncError('symlink', '初始拉取不跟随本地符号链接。')
    }
    await writeFile(target, content.text, { encoding: 'utf8', flag: 'wx' })
    completed++
    onProgress?.({ phase: 'pulling', completed, total, detail: name })
  }
  for (const name of binaryNames) {
    onProgress?.({ phase: 'pulling', completed, total, detail: name })
    const target = localPath(root, name)
    if (overwrite) {
      let local
      try { local = await readLocalBinary(root, name) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (local) {
        const buffer = await remote.readFile(name)
        if (!local.buffer.equals(buffer)) await replaceLocalBinary(root, name, local, buffer)
        completed++
        onProgress?.({ phase: 'pulling', completed, total, detail: name })
        continue
      }
    }
    if (skipExisting) {
      try {
        const info = await lstat(target)
        if (info.isSymbolicLink() || !info.isFile()) throw new SyncError('invalid_file', '绑定目录存在非普通文件，未覆盖。')
        completed++
        onProgress?.({ phase: 'pulling', completed, total, detail: name })
        continue
      } catch (e) { if (e.code !== 'ENOENT') throw e }
    }
    const buffer = await remote.readFile(name)
    let parent = path.resolve(root)
    for (const part of name.split('/').slice(0, -1)) {
      parent = path.join(parent, part)
      await mkdir(parent, { recursive: true })
      if ((await lstat(parent)).isSymbolicLink()) throw new SyncError('symlink', '初始拉取不跟随本地符号链接。')
    }
    await writeFile(target, buffer, { flag: 'wx' })
    completed++
    onProgress?.({ phase: 'pulling', completed, total, detail: name })
  }
  return [...names, ...binaryNames]
}

export class SyncEngine extends EventEmitter {
  constructor({ root, remote, stateFile, debounceMs = 400, pollMs = 2500 }) {
    super()
    this.root = path.resolve(root)
    this.remote = remote
    this.stateFile = stateFile
    this.debounceMs = debounceMs
    this.pollMs = pollMs
    this.baseline = {}
    this.files = {}
    this.pending = new Map()
    this.chain = Promise.resolve()
    this.watcher = null
    this.stopped = true
    this.pollTimer = null
    this.pollIndex = 0
    this.deletions = new DeletionSync(this.root, remote)
    this.nextDeletionScan = 0
    this.activeBatch = new Set()
    this.startupProgress = null
    this.knownProjectName = null
  }
  computeProgress() {
    if (this.stopped) return null
    if (this.startupProgress) return { ...this.startupProgress }
    const activeEntries = Object.entries(this.files)
      .filter(([, value]) => ['pending', 'syncing', 'pulling'].includes(value?.state))
    if (!activeEntries.length) return null
    const batch = this.activeBatch.size ? [...this.activeBatch] : activeEntries.map(([name]) => name)
    let weighted = 0
    let completed = 0
    let detail = null
    let phase = 'syncing'
    for (const name of batch) {
      const state = this.files[name]?.state
      if (state === 'pending') {
        weighted += 0.25
        if (!detail) detail = name
      } else if (state === 'syncing' || state === 'pulling') {
        weighted += 0.65
        detail = name
        phase = state
      } else {
        weighted += 1
        completed++
      }
    }
    const total = batch.length
    const percent = total ? Math.max(8, Math.min(96, Math.round((weighted / total) * 100))) : 0
    return { phase, completed, total, percent, detail, determinate: true }
  }
  snapshot() {
    const pending = !this.stopped && this.deletions.pending
    return {
      running: !this.stopped, root: this.root, files: { ...this.files },
      progress: this.computeProgress(),
      deletion: pending ? { id: pending.id, relative: pending.relative, side: pending.side } : null,
      deletionCheckPaused: !this.stopped && this.deletions.remoteUnavailable
    }
  }
  resolveDeletion(id, remove) {
    const decision = this.chain.then(() => {
      if (this.stopped) throw Error('Sync is stopped.')
      return this.deletions.resolve(id, remove)
    })
    this.chain = decision.catch(() => {})
    return decision
  }
  record(name, value) {
    this.files[name] = value
    const isActive = ['pending', 'syncing', 'pulling'].includes(value?.state)
    if (isActive) {
      this.activeBatch.add(name)
    } else if (this.activeBatch.has(name)) {
      const stillActive = [...this.activeBatch].some(item => ['pending', 'syncing', 'pulling'].includes(this.files[item]?.state))
      if (!stillActive) this.activeBatch.clear()
    }
    this.emit('status', this.snapshot())
  }
  async persist() { await savePrivate(this.stateFile, { root: this.root, baseline: this.baseline }) }
  async start(expectedDocs, { onProgress } = {}) {
    if (!this.stopped) return this.snapshot()
    this.files = {}
    this.pollIndex = 0
    this.activeBatch.clear()
    this.startupProgress = { phase: 'connecting', completed: 0, total: 0, percent: 10, detail: null, determinate: false }
    onProgress?.(this.startupProgress)
    this.deletions = new DeletionSync(this.root, this.remote)
    this.nextDeletionScan = 0
    // A new binding baseline is remote data, never a blanket permission to overwrite it.
    try {
      const stored = JSON.parse(await readFile(this.stateFile, 'utf8'))
      if (stored.root === this.root) this.baseline = stored.baseline || {}
    } catch (e) { if (e.code !== 'ENOENT') throw e }
    this.stopped = false
    try {
      await this.remote.connect()
      this.knownProjectName = typeof this.remote.projectName === 'string' ? this.remote.projectName : null
      await this.deletions.initialize()
      if (expectedDocs?.some(name => !this.remote.docs.has(name))) {
        throw new SyncError('import_documents', '导入后的 TeX 路径与本地不一致。')
      }
      this.watcher = chokidar.watch(this.root, {
        ignoreInitial: true, followSymlinks: false,
        ignored: p => /(?:^|[/\\])(?:\.git|node_modules|\.latex-sync-[^/\\]+)(?:[/\\]|$)/.test(p),
        awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }, atomic: 150
      })
      const changed = file => {
        const name = path.relative(this.root, file).split(path.sep).join('/')
        if (this.remote.docs.has(name)) this.enqueue(name)
      }
      this.watcher.on('add', changed).on('change', changed)
      this.watcher.on('unlinkDir', () => { this.nextDeletionScan = 0 })
      this.watcher.on('unlink', file => {
        const name = path.relative(this.root, file).split(path.sep).join('/')
        if (this.remote.docs.has(name) && !['conflict', 'uncertain'].includes(this.files[name]?.state)) {
          this.record(name, { state: 'local_deleted', message: '本地已删除，未删除远端文件。' })
        }
      })
      this.watcher.on('error', () => this.emit('watchError', { message: '本地文件监听异常，请停止后重启同步。' }))
      await new Promise(resolve => this.watcher.once('ready', resolve))
      const names = [...this.remote.docs.keys()]
      this.chain = this.chain.then(async () => {
        const total = names.length
        let completed = 0
        for (const name of names) {
          this.startupProgress = {
            phase: 'reconciling',
            completed,
            total,
            percent: total ? Math.round((completed / total) * 100) : 100,
            detail: name,
            determinate: total > 0
          }
          onProgress?.(this.startupProgress)
          await this.reconcile(name)
          completed++
        }
        this.startupProgress = { phase: 'reconciling', completed: total, total, percent: 100, detail: null, determinate: true }
        onProgress?.(this.startupProgress)
      })
      await this.chain
      this.startupProgress = null
      this.scheduleRemoteCheck()
      return this.snapshot()
    } catch (e) { this.startupProgress = null; await this.stop(); throw e }
  }
  enqueue(name) {
    if (this.stopped || this.files[name]?.state === 'uncertain') return
    clearTimeout(this.pending.get(name))
    if (this.files[name]?.state !== 'conflict') this.record(name, { state: 'pending' })
    const timer = setTimeout(() => {
      this.pending.delete(name)
      this.chain = this.chain.then(() => this.reconcile(name))
    }, this.debounceMs)
    this.pending.set(name, timer)
  }
  scheduleRemoteCheck() {
    if (this.stopped) return
    this.pollTimer = setTimeout(() => {
      this.chain = this.chain.then(async () => {
        if (this.deletions.ready && Date.now() >= this.nextDeletionScan) {
          this.nextDeletionScan = Date.now() + 12000
          await this.deletions.scan()
          if (typeof this.remote.projectName === 'string' && this.remote.projectName) {
            if (this.knownProjectName && this.remote.projectName !== this.knownProjectName) {
              const from = this.knownProjectName
              const to = this.remote.projectName
              this.knownProjectName = to
              this.emit('remoteRename', { from, to })
            } else if (!this.knownProjectName) {
              this.knownProjectName = this.remote.projectName
            }
          }
        }
        const names = [...this.remote.docs.keys()]
        const count = Math.min(5, names.length)
        for (let index = 0; index < count && !this.stopped; index++) {
          const name = names[this.pollIndex % names.length]
          this.pollIndex++
          if (!this.pending.has(name)) await this.reconcile(name, { remoteCheck: true })
        }
      }).catch(() => {}).finally(() => this.scheduleRemoteCheck())
    }, this.pollMs)
    this.pollTimer.unref?.()
  }
  async reconcile(name, { remoteCheck = false } = {}) {
    if (this.stopped || this.deletions.blocked(name) || this.files[name]?.state === 'uncertain') return
    try {
      const current = await this.remote.read(name)
      const local = await readLocalSnapshot(this.root, name)
      const localHash = hash(local.text)
      const remoteHash = hash(current.text)
      const base = this.baseline[name]
      let next = localHash
      if (localHash !== remoteHash) {
        if (this.files[name]?.state === 'conflict') return
        if (!base || (localHash !== base && remoteHash !== base)) {
          throw new SyncError('conflict', base ? '本地与远端均已修改，请合并内容后再继续。' : '本地与远端内容不同，且没有共同基线，请先手动对齐。')
        }
        if (localHash === base) {
          this.record(name, { state: 'pulling' })
          await replaceLocal(this.root, name, local, current.text)
          next = remoteHash
        } else {
          if (remoteCheck) return
          this.record(name, { state: 'syncing' })
          const confirmed = await this.remote.write(name, local.text, current)
          if (confirmed.text !== local.text) throw new SyncError('uncertain', '远端回读不一致，已暂停此文件。')
        }
      }
      if (base !== next) {
        this.baseline[name] = next
        try { await this.persist() }
        catch (error) {
          if (base) this.baseline[name] = base
          else delete this.baseline[name]
          throw error
        }
      }
      if (this.files[name]?.state !== 'synced') {
        this.record(name, { state: 'synced', at: new Date().toISOString() })
      }
    } catch (error) {
      if (error.code === 'ENOENT') {
        if (!['local_deleted', 'missing_local'].includes(this.files[name]?.state)) this.record(name, { state: 'missing_local' })
        return
      }
      this.record(name, { state: ['conflict', 'uncertain'].includes(error.code) ? error.code : 'error', code: error.code || 'sync_failed', message: error instanceof SyncError ? error.message : '文件同步失败，请检查登录状态、文件权限和网络。' })
    }
  }
  async stop() {
    this.stopped = true
    this.startupProgress = null
    this.activeBatch.clear()
    clearTimeout(this.pollTimer)
    for (const timer of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    await this.watcher?.close()
    this.watcher = null
    await this.chain
    await this.remote.close()
    return this.snapshot()
  }
}
