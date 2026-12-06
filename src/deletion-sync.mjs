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
    return [this.pending?.relative, ...this.suppressed.keys()]
      .some(relative => relative && name.startsWith(relative + '/'))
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
    this.pending = candidate
    await this.remember(folders)
  }

  candidate(relative, side, identity, remoteId) {
    const previous = this.pending
    if (previous?.relative === relative && previous.side === side && previous.identity === identity && previous.remoteId === remoteId) return previous
    return { id: randomUUID(), relative, side, identity, remoteId }
  }

  async resolve(id, remove) {
    const expected = this.pending
    if (!expected || expected.id !== id) throw Error('This deletion request is no longer current.')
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
