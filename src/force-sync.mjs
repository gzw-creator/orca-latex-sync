import path from 'node:path'
import { validateRelative } from './fs-adapter.mjs'
import { SYNC_DOC_RE, SyncError } from './remote.mjs'
import { hash } from './sync.mjs'

const excluded = name => name.split('/').some(part =>
  /^(?:\.git|node_modules|Thumbs\.db|desktop\.ini)$/i.test(part) || part.startsWith('.latex-sync-'))

export async function planForceSync(fs, root, remote, direction, onProgress) {
  const identity = await fs.folderIdentity(root)
  if (!identity || root === fs.dirname(root)) throw new SyncError('force_root', '请选择有效的项目目录。')
  const local = new Map()
  const online = new Map()
  const add = (map, name, entry) => {
    fs.resolveFile(root, validateRelative(name))
    if (!excluded(name)) map.set(name, entry)
  }
  const visit = entries => {
    for (const entry of entries) {
      add(local, entry.path, { kind: entry.kind })
      if (entry.kind === 'dir') visit(entry.children)
    }
  }
  const listing = await fs.listTree(root, Infinity, { strict: true })
  visit(listing.entries)
  for (const [name, id] of remote.folders) add(online, name, { kind: 'dir', id })
  for (const [name, id] of remote.docs) add(online, name, { kind: 'doc', id })
  for (const [name, file] of remote.files) add(online, name, { kind: 'file', id: file.id })

  const reads = [
    ...[...local].filter(([, entry]) => entry.kind !== 'dir').map(([name, entry]) => ({ name, entry, isLocal: true })),
    ...[...online].filter(([, entry]) => entry.kind !== 'dir').map(([name, entry]) => ({ name, entry, isLocal: false }))
  ]
  const batchSize = 4
  for (let index = 0; index < reads.length; index += batchSize) {
    const batch = reads.slice(index, index + batchSize)
    onProgress?.({ completed: index, total: reads.length, detail: batch[0].name })
    const results = await Promise.allSettled(batch.map(async ({ name, entry, isLocal }) => {
      if (isLocal) {
        const remoteKind = online.get(name)?.kind
        entry.kind = remoteKind === 'doc' || (remoteKind !== 'file' && SYNC_DOC_RE.test(name)) ? 'doc' : 'file'
        entry.hash = hash(entry.kind === 'doc' ? (await fs.readTextSnapshot(root, name)).text : (await fs.readBinary(root, name)).buffer)
      } else {
        entry.hash = hash(entry.kind === 'doc' ? (await remote.read(name)).text : await remote.readFile(name))
      }
    }))
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
  }
  const [source, target] = direction === 'push' ? [local, online] : [online, local]
  const removes = [...target.keys()].filter(name => !source.has(name) ||
    (source.get(name).kind === 'dir') !== (target.get(name).kind === 'dir')).sort()
  const deletions = removes.filter(name => !removes.some(parent => name.startsWith(parent + '/')))
    .map(name => ({ action: 'remove', name, kind: target.get(name).kind }))
  if (direction === 'push') {
    const excludedRemote = [...remote.folders.keys(), ...remote.docs.keys(), ...remote.files.keys()].filter(excluded)
    if (deletions.some(item => item.kind === 'dir' && excludedRemote.some(name => name.startsWith(item.name + '/')))) {
      throw new SyncError('force_protected', '待删除的远端目录含有受保护的文件，无法强制同步该目录。')
    }
  }
  const operations = deletions.filter(item => source.has(item.name))
  for (const name of [...source.keys()].sort()) {
    const entry = source.get(name)
    const previous = target.get(name)
    if (entry.kind === 'dir' ? previous?.kind === 'dir' : previous?.hash === entry.hash) continue
    operations.push({ action: previous && previous.kind !== 'dir' && entry.kind !== 'dir' ? 'replace' : 'add', name, kind: entry.kind })
  }
  operations.push(...deletions.filter(item => !source.has(item.name)))
  const fingerprint = JSON.stringify([identity, [...local].sort(), [...online].sort()])
  return { operations, fingerprint, local, online }
}

export async function applyForceSync(fs, root, remote, direction, plan, onProgress) {
  const recovery = []
  const stale = () => new SyncError('force_changed', '同步内容已变化，请重新预览。')
  for (const [index, { action, name, kind }] of plan.operations.entries()) {
    onProgress(index, plan.operations.length, name)
    const targetPath = fs.resolveFile(root, name)
    const local = plan.local.get(name)
    const online = plan.online.get(name)
    if (action === 'remove') {
      if (direction === 'push') {
        if (kind === 'dir') {
          await remote.removeFolder(online.id)
          for (const map of [remote.folders, remote.docs, remote.files]) {
            for (const key of map.keys()) if (key === name || key.startsWith(name + '/')) map.delete(key)
          }
        } else {
          await remote.removeEntry(kind, online.id)
          remote.docs.delete(name)
          remote.files.delete(name)
        }
      } else {
        recovery.push(await fs.quarantine(targetPath))
      }
      continue
    }
    if (kind === 'dir') {
      if (direction === 'pull') await fs.mkdir(targetPath)
      else {
        const parent = path.posix.dirname(name)
        const id = await remote.createFolder(path.posix.basename(name), parent === '.' ? remote.rootFolderId : remote.folders.get(parent))
        remote.folders.set(name, id)
      }
      continue
    }
    const document = kind === 'doc'
    if (direction === 'push') {
      const value = document ? (await fs.readTextSnapshot(root, name)).text : (await fs.readBinary(root, name)).buffer
      if (hash(value) !== local.hash) throw stale()
      if (action === 'add') {
        const result = document ? await remote.createDocument(name, value) : await remote.syncFile(name, value)
        if (result === null) throw stale()
      } else {
        const current = document ? await remote.read(name) : await remote.readFile(name)
        if (hash(document ? current.text : current) !== online.hash) throw stale()
        if (document) await remote.write(name, value, current)
        else await remote.syncFile(name, value, current)
      }
    } else {
      const value = document ? (await remote.read(name)).text : await remote.readFile(name)
      if (hash(value) !== online.hash) throw stale()
      if (action === 'add') {
        if (document) await fs.writeText(root, name, value, { exclusive: true })
        else await fs.writeBinary(root, name, value, { exclusive: true })
      } else {
        const current = document ? await fs.readTextSnapshot(root, name) : await fs.readBinary(root, name)
        if (hash(document ? current.text : current.buffer) !== local.hash) throw stale()
        if (document) await fs.replaceText(root, name, current, value)
        else await fs.replaceBinary(root, name, current, value)
      }
    }
  }
  return recovery
}
