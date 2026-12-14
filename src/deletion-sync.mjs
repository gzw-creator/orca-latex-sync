import { randomUUID } from 'node:crypto'
import { createLocalFs } from './fs-adapter.mjs'

export async function quarantine(directory) {
  return createLocalFs().quarantine(directory)
}

export class DeletionSync {
  constructor(root, remote, fs = createLocalFs()) {
    this.root = root
    this.remote = remote
    this.fs = fs
    this.folders = new Map()
    this.entries = new Map()
    this.suppressed = new Map()
    this.pending = null
    this.ready = false
    this.remoteUnavailable = false
    this.rootIdentity = null
  }

  async initialize() {
    if (typeof this.remote.lifecycle !== 'function') return
    this.rootIdentity = await this.fs.folderIdentity(this.root)
    await this.remember(this.remote.folders ?? new Map())
    for (const name of this.remote.files?.keys() ?? []) {
      if (await this.filePresent(name)) this.rememberFile(name)
    }
    this.ready = true
  }

  async remember(folders) {
    for (const [relative, remoteId] of folders) {
      if (this.folders.has(relative)) continue
      const identity = await this.fs.childIdentity(this.root, relative)
      if (identity) this.folders.set(relative, { remoteId, identity })
    }
  }

  blocked(name) {
    if (this.remoteUnavailable || this.pending?.relative === '') return true
    if (this.pending?.files?.some(file => file.relative === name)) return true
    return [this.pending?.relative, ...this.suppressed.keys()]
      .some(relative => relative && (name === relative || name.startsWith(relative + '/')))
  }

  async filePresent(name) {
    try {
      const info = await this.fs.lstat(this.fs.resolveFile(this.root, name))
      return info.isFile && !info.isSymbolicLink
    } catch (error) { return error.code === 'ENOENT' ? null : false }
  }

  rememberFile(name) {
    if (typeof this.remote.inspectEntries !== 'function' || typeof this.remote.removeEntry !== 'function') return
    const doc = this.remote.docs?.get(name)
    const id = doc ?? this.remote.files?.get(name)?.id
    if (id) this.entries.set(name, { id, kind: doc ? 'doc' : 'file' })
  }

  async missingFile(name) {
    const parent = name.slice(0, name.lastIndexOf('/') + 1).replace(/\/$/, '')
    return (!parent || await this.fs.childIdentity(this.root, parent)) && await this.filePresent(name) === null
  }

  async scan() {
    if (!this.ready) return
    let lifecycle
    try { lifecycle = await this.remote.lifecycle() } catch { return }
    if (lifecycle === 'unknown') {
      this.remoteUnavailable = true
      this.pending = null
      return
    }
    this.remoteUnavailable = false
    const root = await this.fs.folderIdentity(this.root)
    if (lifecycle === 'trashed' || root === null) {
      const side = lifecycle === 'trashed' && root && root === this.rootIdentity
        ? 'remote' : lifecycle === 'active' && root === null && this.rootIdentity && this.remote.owner ? 'local' : null
      this.pending = side ? this.candidate('', side, this.rootIdentity, null) : null
      this.remoteUnavailable = true
      return
    }
    if (!root || root !== this.rootIdentity) {
      this.pending = null
      this.remoteUnavailable = true
      return
    }
    let folders
    try { folders = await this.remote.inspectFolders() } catch { return }
    const remoteIds = new Set(folders.values())
    let candidate = null
    for (const [relative, saved] of this.folders) {
      if ([...this.suppressed.keys()].some(parent => relative.startsWith(parent + '/'))) continue
      const identity = await this.fs.childIdentity(this.root, relative)
      const current = folders.get(relative)
      if (current && identity) {
        this.folders.set(relative, { remoteId: current, identity })
        this.suppressed.delete(relative)
        continue
      }
      if (this.suppressed.has(relative)) continue
      const side = identity === null && current === saved.remoteId ? 'local'
        : identity === saved.identity && !current && !remoteIds.has(saved.remoteId) ? 'remote' : null
      if (side) {
        candidate = this.candidate(relative, side, saved.identity, saved.remoteId)
        break
      }
    }
    if (!candidate) {
      const files = []
      const scanned = this.fs.isRemote && this.fs.scanDocs
        ? await this.fs.scanDocs(this.root, [...this.entries.keys()])
        : null
      let tree
      for (const [name, entry] of this.entries) {
        if (scanned?.get(name)?.state === 'file') {
          this.suppressed.delete(name)
          continue
        }
        if (!await this.missingFile(name)) {
          if (await this.filePresent(name)) this.suppressed.delete(name)
          continue
        }
        if (this.suppressed.has(name)) continue
        tree ??= await this.remote.inspectEntries()
        const id = entry.kind === 'doc' ? tree.docs.get(name) : tree.files.get(name)?.id
        if (id === entry.id) {
          files.push({ relative: name, remoteId: id, kind: entry.kind })
        }
      }
      if (files.length) {
        const previous = this.pending
        candidate = JSON.stringify(previous?.files) === JSON.stringify(files)
          ? previous
          : { id: randomUUID(), side: 'local', files }
      }
    }
    this.pending = candidate
    await this.remember(folders)
  }

  candidate(relative, side, identity, remoteId) {
    const previous = this.pending
    if (previous?.relative === relative && previous.side === side && previous.identity === identity && previous.remoteId === remoteId) return previous
    return { id: randomUUID(), relative, side, identity, remoteId }
  }

  async resolveFiles(expected, remove, selected) {
    const chosen = new Set(remove && Array.isArray(selected) ? selected : [])
    if (remove && (!chosen.size || [...chosen].some(name => !expected.files.some(file => file.relative === name)))) {
      throw Error('Select files from the current deletion list.')
    }
    const targets = expected.files.filter(file => chosen.has(file.relative))
    if (remove) {
      await this.scan()
      if (this.pending?.id !== expected.id) throw Error('The deletion changed or could not be verified. Check both sides and try again.')
    }
    for (const file of expected.files) {
      if (!chosen.has(file.relative)) this.suppressed.set(file.relative, true)
    }
    const files = []
    const failed = []
    for (const file of targets) {
      const { relative, kind, remoteId } = file
      try {
        if (!await this.missingFile(relative)) throw Error('The local file is no longer missing.')
        await this.remote.removeEntry(kind, remoteId)
        const tree = await this.remote.inspectEntries()
        if (tree.docs.has(relative) || tree.files.has(relative)) throw Error('The remote file deletion could not be verified.')
        this.remote.docs?.delete(relative)
        this.remote.files?.delete(relative)
        this.entries.delete(relative)
        files.push(relative)
      } catch {
        failed.push(relative)
      }
    }
    this.pending = null
    return { root: false, removed: files.length > 0, recoveryPath: null, files, failed }
  }

  async resolve(id, remove, selected) {
    const expected = this.pending
    if (!expected || expected.id !== id) throw Error('This deletion request is no longer current.')
    if (expected.files) return this.resolveFiles(expected, remove, selected)
    if (!remove) {
      this.pending = null
      if (expected.relative) this.suppressed.set(expected.relative, true)
      return { root: expected.relative === '', removed: false, recoveryPath: null }
    }
    // A stale or unreachable provider must not authorize a deletion.
    this.pending = null
    await this.scan()
    const current = this.pending
    if (!current || current.relative !== expected.relative || current.side !== expected.side ||
        current.identity !== expected.identity || current.remoteId !== expected.remoteId) {
      throw Error('The deletion changed or could not be verified. Check both sides and try again.')
    }
    let recoveryPath = null
    if (current.side === 'remote') {
      recoveryPath = await this.fs.quarantine(current.relative ? this.fs.join(this.root, current.relative) : this.root)
    } else if (!current.relative) await this.remote.trashProject()
    else await this.remote.removeFolder(current.remoteId)
    this.pending = null
    if (current.relative) this.suppressed.set(current.relative, true)
    return { root: current.relative === '', removed: true, recoveryPath }
  }
}
