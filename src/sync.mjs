import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import chokidar from 'chokidar'
import { savePrivate } from './session.mjs'
import { SyncError, SYNC_DOC_RE, SYNC_ASSET_RE } from './remote.mjs'
import { DeletionSync } from './deletion-sync.mjs'
import { createLocalFs, localFilePath } from './fs-adapter.mjs'

const defaultLocalFs = createLocalFs()

export const hash = text => createHash('sha256').update(text).digest('hex')
export function localPath(root, relative) {
  return localFilePath(root, relative)
}

export async function readLocal(root, relative) {
  return (await defaultLocalFs.readTextSnapshot(root, relative)).text
}

export async function readLocalBinary(root, relative) {
  return defaultLocalFs.readBinary(root, relative)
}

export async function initializeLocal(remote, root, { skipExisting = false, overwrite = false, onProgress, fs = defaultLocalFs } = {}) {
  await fs.mkdir(root, { recursive: true })
  onProgress?.({ phase: 'connecting', completed: 0, total: 0, detail: null })
  const names = await remote.connect()
  const binaryNames = remote.files instanceof Map && typeof remote.readFile === 'function' ? [...remote.files.keys()] : []
  const total = names.length + binaryNames.length
  let completed = 0
  onProgress?.({ phase: 'pulling', completed, total, detail: names[0] || binaryNames[0] || null })
  for (const name of names) {
    onProgress?.({ phase: 'pulling', completed, total, detail: name })
    const target = fs.resolveFile(root, name)
    if (overwrite) {
      let local
      try { local = await fs.readTextSnapshot(root, name) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (local) {
        const content = await remote.read(name)
        if (local.text !== content.text) await fs.replaceText(root, name, local, content.text)
        completed++
        onProgress?.({ phase: 'pulling', completed, total, detail: name })
        continue
      }
    }
    if (skipExisting) {
      try {
        const info = await fs.lstat(target)
        if (info.isSymbolicLink || !info.isFile) throw new SyncError('invalid_file', '绑定目录存在非普通文件，未覆盖。')
        completed++
        onProgress?.({ phase: 'pulling', completed, total, detail: name })
        continue
      } catch (e) { if (e.code !== 'ENOENT') throw e }
    }
    const content = await remote.read(name)
    await fs.writeText(root, name, content.text, { exclusive: true })
    completed++
    onProgress?.({ phase: 'pulling', completed, total, detail: name })
  }
  for (const name of binaryNames) {
    onProgress?.({ phase: 'pulling', completed, total, detail: name })
    const target = fs.resolveFile(root, name)
    if (overwrite) {
      let local
      try { local = await fs.readBinary(root, name) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (local) {
        const buffer = await remote.readFile(name)
        if (!local.buffer.equals(buffer)) await fs.replaceBinary(root, name, local, buffer)
        completed++
        onProgress?.({ phase: 'pulling', completed, total, detail: name })
        continue
      }
    }
    if (skipExisting) {
      try {
        const info = await fs.lstat(target)
        if (info.isSymbolicLink || !info.isFile) throw new SyncError('invalid_file', '绑定目录存在非普通文件，未覆盖。')
        completed++
        onProgress?.({ phase: 'pulling', completed, total, detail: name })
        continue
      } catch (e) { if (e.code !== 'ENOENT') throw e }
    }
    const buffer = await remote.readFile(name)
    await fs.writeBinary(root, name, buffer, { exclusive: true })
    completed++
    onProgress?.({ phase: 'pulling', completed, total, detail: name })
  }
  return [...names, ...binaryNames]
}

export class SyncEngine extends EventEmitter {
  constructor({ root, remote, stateFile, debounceMs = 400, pollMs = 2500, fs = defaultLocalFs }) {
    super()
    this.fs = fs
    this.root = fs.resolve(root)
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
    this.deletions = new DeletionSync(this.root, remote, fs)
    this.nextDeletionScan = 0
    this.activeBatch = new Set()
    this.startupProgress = null
    this.knownProjectName = null
    this.remoteFileSigs = new Map()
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
      deletion: pending ? {
        id: pending.id,
        side: pending.side,
        ...(pending.files
          ? { files: pending.files.map(file => file.relative) }
          : { relative: pending.relative })
      } : null,
      deletionCheckPaused: !this.stopped && this.deletions.remoteUnavailable
    }
  }
  resolveDeletion(id, remove, selected) {
    const decision = this.chain.then(async () => {
      if (this.stopped) throw Error('Sync is stopped.')
      const result = await this.deletions.resolve(id, remove, selected)
      if (result.files?.length) {
        for (const file of result.files) {
          delete this.baseline[file]
          delete this.files[file]
        }
        await this.persist()
      }
      return result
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
  isAsset(name) {
    return !this.remote.docs.has(name) && SYNC_ASSET_RE.test(name) && typeof this.remote.syncFile === 'function'
  }
  mappedNames() {
    const assets = [...(this.remote.files?.keys() ?? [])].filter(name => this.isAsset(name))
    return [...this.remote.docs.keys(), ...assets]
  }
  canCreate(name) {
    return (this.isAsset(name) || (typeof this.remote.createDocument === 'function' && SYNC_DOC_RE.test(name))) &&
      !name.split('/').some(part => part.startsWith('.') || part === 'node_modules') &&
      !Object.hasOwn(this.baseline, name) && !this.remote.files?.has(name)
  }
  async localAdditions() {
    if (typeof this.remote.createDocument !== 'function' && typeof this.remote.syncFile !== 'function') return []
    const { entries } = await this.fs.listTree(this.root, Infinity)
    const names = []
    const visit = nodes => {
      for (const entry of nodes) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        if (entry.kind === 'dir') visit(entry.children)
        else if (!this.remote.docs.has(entry.path) && this.canCreate(entry.path)) names.push(entry.path)
      }
    }
    visit(entries)
    return names
  }
  async start(expectedDocs, { onProgress } = {}) {
    if (!this.stopped) return this.snapshot()
    this.files = {}
    this.pollIndex = 0
    this.activeBatch.clear()
    this.remoteFileSigs.clear()
    this.startupProgress = { phase: 'connecting', completed: 0, total: 0, percent: 10, detail: null, determinate: false }
    onProgress?.(this.startupProgress)
    this.deletions = new DeletionSync(this.root, this.remote, this.fs)
    this.nextDeletionScan = 0
    try {
      const stored = JSON.parse(await readFile(this.stateFile, 'utf8'))
      if (stored.root === this.root) this.baseline = stored.baseline || {}
    } catch (e) { if (e.code !== 'ENOENT') throw e }
    this.stopped = false
    try {
      await this.remote.connect({ allowEmpty: true })
      this.knownProjectName = typeof this.remote.projectName === 'string' ? this.remote.projectName : null
      await this.deletions.initialize()
      for (const name of this.mappedNames()) {
        if (Object.hasOwn(this.baseline, name)) this.deletions.rememberFile(name)
      }
      if (expectedDocs?.some(name => !this.remote.docs.has(name))) {
        throw new SyncError('import_documents', '导入后的 TeX 路径与本地不一致。')
      }
      if (!this.fs.isRemote) {
        this.watcher = chokidar.watch(this.root, {
          ignoreInitial: true, followSymlinks: false,
          ignored: p => /(?:^|[/\\])(?:\.git|node_modules|\.latex-sync-[^/\\]+)(?:[/\\]|$)/.test(p),
          awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }, atomic: 150
        })
        const changed = file => {
          const name = path.relative(this.root, file).split(path.sep).join('/')
          if (this.remote.docs.has(name) || (this.isAsset(name) && this.remote.files.has(name)) || this.canCreate(name)) this.enqueue(name)
        }
        this.watcher.on('add', changed).on('change', changed)
        this.watcher.on('unlinkDir', () => { this.nextDeletionScan = 0 })
        this.watcher.on('unlink', file => {
          this.nextDeletionScan = 0
          const name = path.relative(this.root, file).split(path.sep).join('/')
          if (this.remote.docs.has(name) && !['conflict', 'uncertain'].includes(this.files[name]?.state)) {
            this.record(name, { state: 'local_deleted', message: '本地已删除，未删除远端文件。' })
          }
        })
        this.watcher.on('error', () => this.emit('watchError', { message: '本地文件监听异常，请停止后重启同步。' }))
        await new Promise(resolve => this.watcher.once('ready', resolve))
      }
      this.chain = this.chain.then(async () => {
        const names = [...this.mappedNames(), ...await this.localAdditions()]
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
        if (this.fs.isRemote && typeof this.fs.scanDocs === 'function') {
          const scanned = await this.fs.scanDocs(this.root, names).catch(() => null)
          if (scanned) {
            for (const [name, entry] of scanned) this.remoteFileSigs.set(name, entry)
          }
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
        if (Date.now() >= this.nextDeletionScan) {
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
          if (this.fs.isRemote) {
            for (const name of await this.localAdditions()) await this.reconcile(name)
          }
        }
        const names = this.mappedNames()
        const changedRemoteLocal = new Set()
        if (this.fs.isRemote && typeof this.fs.scanDocs === 'function' && names.length) {
          const scanned = await this.fs.scanDocs(this.root, names).catch(() => null)
          if (scanned) {
            for (const name of names) {
              const prev = this.remoteFileSigs.get(name)
              const curr = scanned.get(name)
              if (!curr) continue
              if (curr.state === 'missing') {
                if (prev?.state === 'file' && !['conflict', 'uncertain'].includes(this.files[name]?.state)) {
                  this.record(name, { state: 'local_deleted', message: '本地已删除，未删除远端文件。' })
                }
              } else if (!prev || prev.state !== curr.state || prev.sig !== curr.sig) {
                changedRemoteLocal.add(name)
              }
              this.remoteFileSigs.set(name, curr)
            }
          }
        }
        for (const name of changedRemoteLocal) {
          if (this.stopped) break
          await this.reconcile(name, { remoteCheck: false })
        }
        const docs = [...this.remote.docs.keys()]
        const count = Math.min(5, docs.length)
        for (let index = 0; index < count && !this.stopped; index++) {
          const name = docs[this.pollIndex % docs.length]
          this.pollIndex++
          if (!this.pending.has(name) && !changedRemoteLocal.has(name)) {
            await this.reconcile(name, { remoteCheck: true })
          }
        }
      }).catch(() => {}).finally(() => this.scheduleRemoteCheck())
    }, this.pollMs)
    this.pollTimer.unref?.()
  }
  async reconcile(name, { remoteCheck = false } = {}) {
    if (this.stopped || this.deletions.blocked(name) || this.files[name]?.state === 'uncertain') return
    try {
      const asset = this.isAsset(name)
      const creating = asset ? !this.remote.files.has(name) : !this.remote.docs.has(name)
      if (creating && (remoteCheck || !this.canCreate(name) || this.files[name]?.state === 'conflict')) return
      const local = asset ? await this.fs.readBinary(this.root, name) : await this.fs.readTextSnapshot(this.root, name)
      const value = asset ? local.buffer : local.text
      let current
      if (creating) {
        this.record(name, { state: 'syncing' })
        current = asset ? await this.remote.syncFile(name, value) : await this.remote.createDocument(name, value)
        if (current && hash(asset ? current : current.text) !== hash(value)) throw new SyncError('uncertain', '远端回读不一致，已暂停此文件。')
        await this.deletions.remember(this.remote.folders ?? new Map())
      }
      current ??= asset ? await this.remote.readFile(name) : await this.remote.read(name)
      this.deletions.rememberFile(name)
      const localHash = hash(value)
      const remoteHash = hash(asset ? current : current.text)
      const base = this.baseline[name]
      let next = localHash
      if (localHash !== remoteHash) {
        if (this.files[name]?.state === 'conflict') return
        if (!base || (localHash !== base && remoteHash !== base)) {
          throw new SyncError('conflict', base ? '本地与远端均已修改，请合并内容后再继续。' : '本地与远端内容不同，且没有共同基线，请先手动对齐。')
        }
        if (localHash === base) {
          this.record(name, { state: 'pulling' })
          if (asset) await this.fs.replaceBinary(this.root, name, local, current)
          else await this.fs.replaceText(this.root, name, local, current.text)
          next = remoteHash
        } else {
          if (remoteCheck) return
          this.record(name, { state: 'syncing' })
          const confirmed = asset ? await this.remote.syncFile(name, value, current) : await this.remote.write(name, value, current)
          if (hash(asset ? confirmed : confirmed.text) !== localHash) throw new SyncError('uncertain', '远端回读不一致，已暂停此文件。')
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
    this.remoteFileSigs.clear()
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
