import path from 'node:path'
import { readFile, readdir, stat } from 'node:fs/promises'
import { projectId, savePrivate, SITE, stateDir } from './session.mjs'
import { hash } from './sync.mjs'
import { createLocalFs } from './fs-adapter.mjs'

const maxEntries = 100
const defaultLocalFs = createLocalFs()

export function bindingStateFile(projectUrl, root, hostKey = 'local') {
  const id = projectId(projectUrl)
  const bindingId = new URL(projectUrl).origin === SITE ? id : projectUrl.replace(/\/$/, '')
  const key = hostKey && hostKey !== 'local' ? `${hostKey}\n${bindingId}\n${root}` : `${bindingId}\n${root}`
  return path.join(stateDir(), 'bindings', hash(key) + '.json')
}

function entryId(url, localDir, hostKey = 'local') {
  const isRemote = hostKey && hostKey !== 'local'
  const directory = isRemote ? path.posix.resolve(localDir) : path.resolve(localDir)
  const normalizedDir = !isRemote && process.platform === 'win32' ? directory.toLowerCase() : directory
  return hash((isRemote ? `${hostKey}\n` : '') + url.replace(/\/$/, '') + '\n' + normalizedDir)
}

async function readHistory() {
  try {
    const value = JSON.parse(await readFile(path.join(stateDir(), 'binding-history.json'), 'utf8'))
    if (!Array.isArray(value)) return []
    return value.filter(item => typeof item?.projectUrl === 'string' && typeof item.localDir === 'string' &&
      (path.isAbsolute(item.localDir) || path.posix.isAbsolute(item.localDir)) && typeof item.name === 'string' && Number.isFinite(item.usedAt))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

async function persist(entries) {
  const seen = new Set()
  const unique = []
  for (const entry of [...entries].sort((a, b) => b.usedAt - a.usedAt)) {
    const id = entryId(entry.projectUrl, entry.localDir, entry.hostKey || 'local')
    if (seen.has(id)) continue
    seen.add(id)
    unique.push(entry)
    if (unique.length >= maxEntries) break
  }
  await savePrivate(path.join(stateDir(), 'binding-history.json'), unique)
  return unique
}

export async function rememberBinding(project, localDir, previousDir, hostKey = 'local') {
  const isRemote = hostKey && hostKey !== 'local'
  const validPath = typeof localDir === 'string' && (isRemote ? path.posix.isAbsolute(localDir) : path.isAbsolute(localDir))
  if (!project || !validPath) return
  const history = await readHistory()
  const previous = previousDir ? entryId(project.url, previousDir, hostKey) : null
  const resolved = isRemote ? path.posix.resolve(localDir) : path.resolve(localDir)
  const entry = {
    projectUrl: project.url,
    localDir: resolved,
    name: project.name,
    usedAt: Date.now(),
    ...(isRemote ? { hostKey } : {})
  }
  await persist([entry, ...history.filter(item => entryId(item.projectUrl, item.localDir, item.hostKey || 'local') !== previous)])
}

export async function forgetBinding(projectUrl, localDir, hostKey = 'local') {
  const isRemote = hostKey && hostKey !== 'local'
  const validPath = typeof localDir === 'string' && (isRemote ? path.posix.isAbsolute(localDir) : path.isAbsolute(localDir))
  if (typeof projectUrl !== 'string' || !validPath) return
  const history = await readHistory()
  const target = entryId(projectUrl, localDir, hostKey)
  const next = history.filter(item => entryId(item.projectUrl, item.localDir, item.hostKey || 'local') !== target)
  if (next.length !== history.length) await persist(next)
}

export async function pruneBindings(site, projects, fs = defaultLocalFs) {
  const hostKey = fs.hostKey || 'local'
  const history = await readHistory()
  const kept = []
  for (const item of history) {
    if ((item.hostKey || 'local') !== hostKey || !item.projectUrl.startsWith(site + '/project/')) {
      kept.push(item)
      continue
    }
    const projectExists = projects.some(row => row.url === item.projectUrl)
    const folderExists = (await fs.stat(item.localDir).catch(() => null))?.isDirectory === true
    if (projectExists && folderExists) kept.push(item)
  }
  if (kept.length !== history.length) await persist(kept)
  return history.length - kept.length
}

async function recoverHistory(projects) {
  const directory = path.join(stateDir(), 'bindings')
  const filenames = await readdir(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  const recovered = []
  for (const filename of filenames) {
    if (!/^[a-f\d]{64}\.json$/.test(filename)) continue
    const file = path.join(directory, filename)
    try {
      const { root } = JSON.parse(await readFile(file, 'utf8'))
      if (typeof root !== 'string' || !path.isAbsolute(root)) continue
      const project = projects.find(item => path.basename(bindingStateFile(item.url, root)) === filename)
      if (!project || !(await stat(root)).isDirectory()) continue
      recovered.push({ projectUrl: project.url, localDir: root, name: project.name, usedAt: (await stat(file)).mtimeMs })
    } catch { /* An unreadable old baseline cannot identify a binding. */ }
  }
  return recovered
}

export async function listBindings(site, projects, settings, fs = defaultLocalFs) {
  const hostKey = fs.hostKey || 'local'
  const isRemote = hostKey !== 'local'
  const stored = await readHistory()
  const known = new Set(stored.map(item => entryId(item.projectUrl, item.localDir, item.hostKey || 'local')))
  const extra = isRemote ? [] : (await recoverHistory(projects)).filter(item => !known.has(entryId(item.projectUrl, item.localDir, 'local')))
  const current = projects.find(project => project.url === settings.projectUrl)
  const validCurrentDir = fs.isAbsolute(settings.localDir || '')
  if (current && validCurrentDir && !known.has(entryId(current.url, settings.localDir, hostKey))) {
    extra.unshift({
      projectUrl: current.url,
      localDir: fs.resolve(settings.localDir),
      name: current.name,
      usedAt: Date.now(),
      ...(isRemote ? { hostKey } : {})
    })
  }
  const entries = extra.length ? await persist([...stored, ...extra]) : stored
  const currentId = settings.projectUrl && validCurrentDir ? entryId(settings.projectUrl, settings.localDir, hostKey) : ''
  return Promise.all(entries.filter(item => (item.hostKey || 'local') === hostKey && item.projectUrl.startsWith(site + '/project/')).map(async item => {
    const project = projects.find(row => row.url === item.projectUrl)
    const id = entryId(item.projectUrl, item.localDir, hostKey)
    const folderAvailable = (await fs.stat(item.localDir).catch(() => null))?.isDirectory === true
    return {
      ...item,
      id,
      name: project?.name ?? item.name,
      current: id === currentId,
      available: Boolean(project && folderAvailable),
      reason: !project ? 'project' : !folderAvailable ? 'folder' : null
    }
  }))
}
