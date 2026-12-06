import path from 'node:path'
import { lstat, mkdtemp, rename, rmdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

async function folderIdentity(directory) {
  try {
    const info = await lstat(directory, { bigint: true })
    return info.isDirectory() ? `${info.dev}:${info.ino}` : false
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    return false
  }
}

async function childIdentity(root, relative) {
  let current = root
  let identity
  for (const segment of relative.split('/')) {
    if (!segment || ['.', '..'].includes(segment) || /[\\:*?"<>|]/.test(segment)) return false
    current = path.join(current, segment)
    identity = await folderIdentity(current)
    if (!identity) return identity
  }
  return identity
}

export async function quarantine(directory) {
  const parent = path.dirname(directory)
  if (parent === directory) throw Error('A filesystem root cannot be moved.')
  const recovery = await mkdtemp(path.join(parent, '.latex-sync-trash-'))
  const destination = path.join(recovery, path.basename(directory))
  try { await rename(directory, destination) }
  catch (error) { await rmdir(recovery).catch(() => {}); throw error }
  return destination
}

export class DeletionSync {
  constructor(root, remote) {
    this.root = root
    this.remote = remote
    this.folders = new Map()
    this.suppressed = new Map()
    this.pending = null
    this.ready = false
    this.remoteUnavailable = false
    this.rootIdentity = null
  }

  async initialize() {
    if (typeof this.remote.lifecycle !== 'function') return
    this.rootIdentity = await folderIdentity(this.root)
    await this.remember(this.remote.folders ?? new Map())
    this.ready = true
  }

  async remember(folders) {
    for (const [relative, remoteId] of folders) {
      if (this.folders.has(relative)) continue
      const identity = await childIdentity(this.root, relative)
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
    const root = await folderIdentity(this.root)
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
      const identity = await childIdentity(this.root, relative)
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
      recoveryPath = await quarantine(current.relative ? path.join(this.root, current.relative) : this.root)
    } else if (!current.relative) await this.remote.trashProject()
    else await this.remote.removeFolder(current.remoteId)
    this.pending = null
    if (current.relative) this.suppressed.set(current.relative, true)
    return { root: current.relative === '', removed: true, recoveryPath }
  }
}
