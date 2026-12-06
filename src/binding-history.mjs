import path from 'node:path'
import { readFile, readdir, stat } from 'node:fs/promises'
import { projectId, savePrivate, SITE, stateDir } from './session.mjs'
import { hash } from './sync.mjs'

const maxEntries = 100

export function bindingStateFile(projectUrl, root) {
  const id = projectId(projectUrl)
  const bindingId = new URL(projectUrl).origin === SITE ? id : projectUrl.replace(/\/$/, '')
  return path.join(stateDir(), 'bindings', hash(bindingId + '\n' + root) + '.json')
}

function entryId(url, localDir) {
  const directory = path.resolve(localDir)
  return hash(url.replace(/\/$/, '') + '\n' + (process.platform === 'win32' ? directory.toLowerCase() : directory))
}

async function readHistory() {
  try {
    const value = JSON.parse(await readFile(path.join(stateDir(), 'binding-history.json'), 'utf8'))
    if (!Array.isArray(value)) return []
    return value.filter(item => typeof item?.projectUrl === 'string' && typeof item.localDir === 'string' &&
      path.isAbsolute(item.localDir) && typeof item.name === 'string' && Number.isFinite(item.usedAt))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

async function persist(entries) {
  const seen = new Set()
  const unique = []
  for (const entry of [...entries].sort((a, b) => b.usedAt - a.usedAt)) {
    const id = entryId(entry.projectUrl, entry.localDir)
    if (seen.has(id)) continue
    seen.add(id)
    unique.push(entry)
    if (unique.length >= maxEntries) break
  }
  await savePrivate(path.join(stateDir(), 'binding-history.json'), unique)
  return unique
}

export async function rememberBinding(project, localDir, previousDir) {
  if (!project || typeof localDir !== 'string' || !path.isAbsolute(localDir)) return
  const history = await readHistory()
  const previous = previousDir ? entryId(project.url, previousDir) : null
  const entry = { projectUrl: project.url, localDir: path.resolve(localDir), name: project.name, usedAt: Date.now() }
  await persist([entry, ...history.filter(item => entryId(item.projectUrl, item.localDir) !== previous)])
}

export async function forgetBinding(projectUrl, localDir) {
  if (typeof projectUrl !== 'string' || typeof localDir !== 'string' || !path.isAbsolute(localDir)) return
  const history = await readHistory()
  const target = entryId(projectUrl, localDir)
  const next = history.filter(item => entryId(item.projectUrl, item.localDir) !== target)
  if (next.length !== history.length) await persist(next)
}

export async function pruneBindings(site, projects) {
  const history = await readHistory()
  const kept = []
  for (const item of history) {
    if (!item.projectUrl.startsWith(site + '/project/')) {
      kept.push(item)
      continue
    }
    const projectExists = projects.some(row => row.url === item.projectUrl)
    const folderExists = (await stat(item.localDir).catch(() => null))?.isDirectory() === true
    if (projectExists && folderExists) kept.push(item)
  }
  if (kept.length !== history.length) await persist(kept)
  return history.length - kept.length
}

async function recoverHistory(projects) {
  // Older versions named their baseline files with the project URL/ID and
  // directory hash. Use those records only when the current project list
  // supplies an exact match and the directory still exists.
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

export async function listBindings(site, projects, settings) {
  const stored = await readHistory()
  const known = new Set(stored.map(item => entryId(item.projectUrl, item.localDir)))
  const extra = (await recoverHistory(projects)).filter(item => !known.has(entryId(item.projectUrl, item.localDir)))
  const current = projects.find(project => project.url === settings.projectUrl)
  if (current && path.isAbsolute(settings.localDir || '') && !known.has(entryId(current.url, settings.localDir))) {
    extra.unshift({ projectUrl: current.url, localDir: path.resolve(settings.localDir), name: current.name, usedAt: Date.now() })
  }
  const entries = extra.length ? await persist([...stored, ...extra]) : stored
  const currentId = settings.projectUrl && path.isAbsolute(settings.localDir || '') ? entryId(settings.projectUrl, settings.localDir) : ''
  return Promise.all(entries.filter(item => item.projectUrl.startsWith(site + '/project/')).map(async item => {
    const project = projects.find(row => row.url === item.projectUrl)
    const id = entryId(item.projectUrl, item.localDir)
    const folderAvailable = (await stat(item.localDir).catch(() => null))?.isDirectory() === true
    return { ...item, id, name: project?.name ?? item.name, current: id === currentId, available: Boolean(project && folderAvailable),
      reason: !project ? 'project' : !folderAvailable ? 'folder' : null }
  }))
}
