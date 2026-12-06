import path from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { SITE, OVERLEAF, SITE_NAMES, defaultSession, openSession, readSession, savePrivate, projectId, normalizeSiteOrigin, registerCustomSite, unregisterCustomSite, isKnownSite, siteDisplayName, loadCustomSites, saveCustomSites } from './session.mjs'
import { OverleafRemote, SyncError, SYNC_DOC_RE } from './remote.mjs'
import { planUpload, buildProjectZip, importProject } from './project-upload.mjs'
import { SyncEngine, initializeLocal, localPath, readLocal, readLocalBinary, hash } from './sync.mjs'
import { quarantine } from './deletion-sync.mjs'
import { LoginFlow } from './login-flow.mjs'
import { listProjects, renameProject } from './projects.mjs'
import { createWorkspaceRouter } from './workspace-routing.mjs'
import { bindingStateFile, forgetBinding, listBindings, pruneBindings, rememberBinding } from './binding-history.mjs'

let dispose

async function assertLocalDirEmpty(directory, code = 'upload_input') {
  let info
  try { info = await lstat(directory) }
  catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  if (!info.isDirectory()) throw new SyncError(code, '请选择一个有效的本地文件夹。')
  const entries = await readdir(directory)
  if (entries.length > 0) throw new SyncError(code, '本地目标目录不是空文件夹。')
}

function isRemoteProjectEmpty(remote, connectedNames) {
  if (typeof remote.isEmpty === 'boolean') return remote.isEmpty
  return (!connectedNames || connectedNames.length === 0) && !(remote.files?.size) && !(remote.folders?.size)
}

function validFolderName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 && name.trim() === name
    && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !name.endsWith('.')
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
}

async function checkFolderMove(from, to) {
  const source = await lstat(from)
  if (!source.isDirectory()) throw new SyncError('rename_input', 'The bound path must be a regular folder.')
  if (from === to) return
  const worktreeLink = await lstat(path.join(from, '.git')).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (worktreeLink?.isFile()) throw new SyncError('rename_input', 'Move this linked Git worktree in Git or Orca first, then bind its new folder.')
  const target = await lstat(to).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  const sameWindowsFolder = target && process.platform === 'win32' && from.toLowerCase() === to.toLowerCase()
    && source.dev === target.dev && source.ino === target.ino
  if (target && !sameWindowsFolder) throw new SyncError('rename_input', 'A file or folder already exists at the new path.')
}

const execFileAsync = promisify(execFile)

function normalizeFsPath(p) {
  const unified = String(p || '').replaceAll('\\', '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

async function findMatchingWorkspaces(orca, fullPath) {
  if (orca.host?.has && !orca.host.has('workspace.list')) return []
  const workspaces = (await orca.host.call('workspace.list', {}).catch(() => null))?.workspaces || []
  const normalizedTarget = normalizeFsPath(fullPath)
  return workspaces
    .filter(ws => ws?.id && ws?.path)
    .map(ws => ({ ws, norm: normalizeFsPath(ws.path) }))
    .filter(({ norm }) => normalizedTarget === norm || normalizedTarget.startsWith(norm + '/'))
    .sort((a, b) => b.norm.length - a.norm.length)
}

async function openInOrcaEditor(orca, fullPath, boundRoot, fallbackWorkspaceId) {
  if (!orca.host?.has || !orca.host.has('editor.open')) {
    throw new SyncError('file_open', '当前环境不支持在 Orca 标签页中打开文件。')
  }
  const tryOpenMatches = async matches => {
    let err
    for (const { ws, norm } of matches) {
      const rel = String(fullPath).replaceAll('\\', '/').slice(norm.length + 1)
      const attempts = rel ? [{ workspaceId: ws.id, path: rel }, { workspaceId: ws.id, path: fullPath }] : [{ workspaceId: ws.id, path: fullPath }]
      for (const params of attempts) {
        try {
          await orca.host.call('editor.open', params)
          if (orca.host.has('workspace.open')) {
            await orca.host.call('workspace.open', { workspaceId: ws.id }).catch(() => {})
          }
          return params
        } catch (error) {
          err = error
        }
      }
    }
    return { err }
  }

  let matches = await findMatchingWorkspaces(orca, fullPath)
  let outcome = matches.length ? await tryOpenMatches(matches) : {}
  if (outcome.workspaceId) return outcome

  // If the bound folder is not yet registered as an Orca workspace, register it automatically as a folder workspace and open immediately.
  if (boundRoot && path.isAbsolute(boundRoot)) {
    try {
      const { ELECTRON_RUN_AS_NODE: _ignored, ...cleanEnv } = process.env
      await execFileAsync('orca', ['repo', 'add', '--path', path.resolve(boundRoot), '--kind', 'folder', '--json'], {
        env: cleanEnv,
        timeout: 15000,
        windowsHide: true
      })
      matches = await findMatchingWorkspaces(orca, fullPath)
      if (matches.length) {
        outcome = await tryOpenMatches(matches)
        if (outcome.workspaceId) return outcome
      }
    } catch (error) {
      orca.log?.(`orca repo add failed for ${boundRoot}: ${error?.message || 'unknown'}`)
    }
  }

  const contextId = fallbackWorkspaceId || (await orca.host.call('workspace.readContext').catch(() => null))?.workspaceId
  let lastError = outcome.err
  if (contextId) {
    try {
      await orca.host.call('editor.open', { workspaceId: contextId, path: fullPath })
      return { workspaceId: contextId, path: fullPath }
    } catch (error) {
      lastError = error
    }
  }

  orca.log?.(`editor.open failed for ${fullPath}: ${lastError?.code || lastError?.message || 'unknown'}`)
  if (lastError?.code === 'capability_denied' || lastError?.code === 'consent_required') {
    throw new SyncError('file_open', 'Orca 未授予打开编辑器标签页的权限，请重新审批加载插件。')
  }
  throw new SyncError('file_open', '无法在 Orca 新标签页打开该文件，请确认文件存在且目录可访问。')
}

async function listProjectTree(root, maxItems = 1000) {
  const budget = { count: 0, truncated: false }
  const walk = async (dir, prefix = '') => {
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) }
    catch { return [] }
    const dirs = []
    const files = []
    for (const entry of entries) {
      if (budget.count >= maxItems) { budget.truncated = true; break }
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name.startsWith('.latex-sync-') || /^(Thumbs\.db|desktop\.ini)$/i.test(entry.name)) continue
      if (entry.isSymbolicLink()) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        budget.count++
        dirs.push({ name: entry.name, path: rel, kind: 'dir', children: await walk(full, rel) })
      } else if (entry.isFile()) {
        budget.count++
        const info = await lstat(full).catch(() => null)
        files.push({ name: entry.name, path: rel, kind: 'file', size: info?.size ?? 0 })
      }
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    return [...dirs, ...files]
  }
  return { root, entries: await walk(root), truncated: budget.truncated }
}

export function createController(orca, { open = openSession, Login = LoginFlow, projectsFrom = listProjects, Remote = OverleafRemote, Engine = SyncEngine, pull = initializeLocal, upload = importProject, renameRemote = renameProject, workspaceRouter } = {}) {
  let engine, connection, flow, settingsTimer, activeKey = ''
  let account = { phase: 'unknown', message: '正在检查登录状态…' }
  let projects = []
  let customSites = []
  let uploadPlan
  let operation = null
  let manualDeletion = null
  let site = SITE
  let internal = false
  let tail = Promise.resolve()
  const serial = action => { const task = tail.then(action); tail = task.catch(() => {}); return task }
  const config = () => orca.settings.get()
  const sessionPath = async (origin = site) => {
    const settings = await config()
    const custom = origin === SITE ? settings.sessionFile : origin === OVERLEAF ? settings.overleafSessionFile : ''
    return String(custom || defaultSession(origin))
  }
  const key = settings => JSON.stringify([settings.localDir, settings.projectUrl, settings.sessionFile, settings.overleafSessionFile])
  const snapshot = async () => {
    const settings = await config()
    return {
      site, customSites: [...customSites], account, projects,
      binding: { localDir: settings.localDir || '', projectUrl: settings.projectUrl || '' },
      sync: engine?.snapshot() || { running: false, files: {}, progress: null },
      operation: operation ? { ...operation } : null
    }
  }
  const runOperation = async (action, phase, fn) => {
    const id = randomUUID()
    operation = { id, action, phase, percent: 4, completed: 0, total: 0, detail: null, determinate: true }
    const update = patch => {
      if (operation?.id !== id) return
      const nextPercent = typeof patch.percent === 'number'
        ? Math.max(operation.percent, Math.min(100, Math.round(patch.percent)))
        : operation.percent
      operation = {
        ...operation,
        ...patch,
        percent: nextPercent
      }
    }
    const range = (from, to, phaseName) => event => {
      const total = event?.total || 0
      const completed = event?.completed || 0
      const ratio = total > 0 ? completed / total : typeof event?.percent === 'number' ? event.percent / 100 : 0
      update({
        phase: phaseName || event?.phase || operation?.phase,
        percent: from + (to - from) * Math.max(0, Math.min(1, ratio)),
        completed,
        total,
        detail: event?.detail ?? null,
        determinate: total > 0 || typeof event?.percent === 'number' ? true : (event?.determinate ?? true)
      })
    }
    try { return await fn({ update, range }) }
    finally { if (operation?.id === id) operation = null }
  }
  const stop = async () => {
    await engine?.stop()
    await connection?.close()
    engine = connection = null
    activeKey = ''
  }
  const setSettings = async values => {
    internal = true
    try { for (const [name, value] of Object.entries(values)) await orca.settings.set(name, value) }
    finally { internal = false }
  }
  const saveBinding = (project, localDir, previousDir) => rememberBinding(project, localDir, previousDir).catch(error => {
    console.warn('Could not save binding history:', error.code || error.name)
  })
  const syncRemoteRename = async (url, rawName, previousName) => {
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (!name) return
    projects = projects.map(item => item.url === url ? { ...item, name } : item)
    const settings = await config()
    if (settings.projectUrl !== url || !settings.localDir || !path.isAbsolute(settings.localDir)) return
    const from = path.resolve(settings.localDir)
    const parent = path.dirname(from)
    if (from === parent || !validFolderName(name) || name.length > 100) return
    const currentBase = path.basename(from)
    const matchesPrevious = !previousName
      || currentBase === previousName
      || (process.platform === 'win32' && currentBase.toLowerCase() === previousName.toLowerCase())
    const to = path.join(parent, name)
    if (!matchesPrevious || from === to) {
      await saveBinding(projects.find(item => item.url === url), from)
      return
    }
    try { await checkFolderMove(from, to) } catch { return }
    const resume = Boolean(settings.enabled)
    await setSettings({ enabled: false })
    await stop()
    try {
      await checkFolderMove(from, to)
      await rename(from, to)
      await setSettings({ localDir: to })
      const previous = await readFile(bindingStateFile(url, from), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      const state = previous && JSON.parse(previous)
      const baseline = state?.root === from ? state.baseline : {}
      await savePrivate(bindingStateFile(url, to), { root: to, baseline })
      await saveBinding(projects.find(item => item.url === url), to, from)
    } catch {
      // Keep original path if rename fails (e.g. locked by another app).
    }
    if (resume) {
      try { await start(); await setSettings({ enabled: true }) }
      catch { await stop() }
    }
  }
  const refresh = async () => {
    let current
    const previousProjects = projects
    try {
      current = await open(await sessionPath())
      projects = await projectsFrom(current.context, site)
      account = { phase: 'authenticated', message: `已登录 · ${projects.length} 个项目`, checkedAt: new Date().toISOString() }
    } catch (error) {
      projects = []
      account = error.code === 'ENOENT' || error.code === 'login_required'
        ? { phase: 'signed_out', message: `请先登录 ${siteDisplayName(site)}。` }
        : { phase: 'unknown', message: '暂时无法读取项目列表，请检查网络或重新登录。' }
    } finally { await current?.close() }
    const settings = await config()
    if (settings.projectUrl) {
      const prev = previousProjects.find(item => item.url === settings.projectUrl)
      const next = projects.find(item => item.url === settings.projectUrl)
      if (prev && next && prev.name !== next.name) {
        await syncRemoteRename(next.url, next.name, prev.name)
      }
    }
    return snapshot()
  }
  const start = async (expectedDocs, onProgress) => {
    const settings = await config()
    if (engine && activeKey === key(settings)) return
    await stop()
    projectId(String(settings.projectUrl || ''))
    const origin = new URL(settings.projectUrl).origin
    if (!settings.localDir || !path.isAbsolute(settings.localDir)) throw Error('请填写本地目录的绝对路径。')
    const root = path.resolve(settings.localDir)
    const boundUrl = settings.projectUrl
    connection = await open(await sessionPath(origin))
    engine = new Engine({ root, remote: new Remote(connection.context, boundUrl), stateFile: bindingStateFile(boundUrl, root) })
    engine.on?.('remoteRename', ({ from, to }) => {
      void serial(() => syncRemoteRename(boundUrl, to, from)).catch(() => {})
    })
    try { await engine.start(expectedDocs, onProgress ? { onProgress } : undefined); activeKey = key(settings) } catch (e) { await stop(); throw e }
  }
  const actions = {
    'app.status': snapshot,
    'site.select': async input => {
      let target
      try { target = normalizeSiteOrigin(input?.site) }
      catch (error) { throw new SyncError('site_input', error.message) }
      if (!Object.hasOwn(SITE_NAMES, target)) {
        registerCustomSite(target)
        if (!customSites.includes(target)) {
          customSites = await saveCustomSites([...customSites, target])
        }
      }
      if (site === target) return snapshot()
      await flow?.close()
      flow = null
      uploadPlan = null
      await setSettings({ site: target })
      site = target
      projects = []
      return refresh()
    },
    'site.addCustom': async input => {
      let target
      try { target = normalizeSiteOrigin(input?.url) }
      catch (error) { throw new SyncError('site_input', error.message) }
      if (!Object.hasOwn(SITE_NAMES, target)) {
        registerCustomSite(target)
        if (!customSites.includes(target)) {
          customSites = await saveCustomSites([...customSites, target])
        }
      }
      await flow?.close()
      flow = null
      uploadPlan = null
      await setSettings({ site: target })
      site = target
      projects = []
      return refresh()
    },
    'site.removeCustom': async input => {
      const target = typeof input?.url === 'string' ? input.url.trim() : ''
      if (!target || Object.hasOwn(SITE_NAMES, target)) throw new SyncError('site_input', '内置站点不可删除。')
      customSites = await saveCustomSites(customSites.filter(item => item !== target))
      unregisterCustomSite(target)
      if (site === target) {
        await flow?.close()
        flow = null
        uploadPlan = null
        await setSettings({ site: SITE })
        site = SITE
        projects = []
        return refresh()
      }
      return snapshot()
    },
    'projects.refresh': refresh,
    'auth.begin': async () => {
      uploadPlan = null
      if (!flow?.context) {
        const settings = await config()
        if (settings.projectUrl?.startsWith(site + '/')) {
          await setSettings({ enabled: false })
          await stop()
        }
        flow = new Login({ sessionFile: await sessionPath(), site })
      }
      account = { phase: 'waiting', message: '请在临时官网窗口完成登录。' }
      const value = await flow.begin()
      if (value.phase === 'authenticated') { flow = null; return { ...value, app: await refresh() } }
      return value
    },
    'auth.poll': async input => {
      if (!flow) throw Error('登录窗口已关闭，请重新登录。')
      const value = await flow.poll(input?.flowId)
      if (value.phase === 'authenticated') { flow = null; return { ...value, app: await refresh() } }
      return value
    },
    'auth.input': input => {
      if (!flow) throw Error('登录窗口已关闭。')
      return flow.input(input)
    },
    'auth.cancel': async () => { await flow?.close(); flow = null; return refresh() },
    'auth.logout': async () => {
      uploadPlan = null
      const settings = await config()
      if (settings.projectUrl?.startsWith(site + '/')) {
        await setSettings({ enabled: false })
        await stop()
      }
      await flow?.close(); flow = null
      const file = await sessionPath()
      // Validate that this is a configured session JSON, not an arbitrary user file.
      try { await readSession(file); await rm(file) } catch (e) { if (e.code !== 'ENOENT') throw Error('无法清除此插件会话，请检查会话文件权限。') }
      account = { phase: 'signed_out', message: '已退出此插件会话。' }; projects = []
      return snapshot()
    },
    'directories.list': async input => {
      if (account.phase !== 'authenticated') throw Error('请先登录再浏览目录。')
      const requested = input?.directory
      if (requested != null && (typeof requested !== 'string' || !path.isAbsolute(requested) || requested.length > 4096)) {
        throw Error('请填写本地目录的绝对路径。')
      }
      const preferred = process.platform === 'linux' && (await stat('/mnt/data').catch(() => null))?.isDirectory()
        ? '/mnt/data'
        : homedir()
      const directory = path.resolve(requested ?? preferred)
      const parent = path.dirname(directory)
      let entries
      try { entries = await readdir(directory, { withFileTypes: true }) }
      catch { throw Error('无法读取此目录，请检查访问权限或选择其他目录。') }
      const children = entries.filter(entry => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        .map(entry => ({ name: entry.name, path: path.join(directory, entry.name) }))
      const places = [{ name: '主目录', path: homedir() }]
      if (preferred !== homedir()) places.push({ name: preferred, path: preferred })
      if (process.platform === 'win32' && directory === parent) {
        const drives = await Promise.all('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async letter => {
          const root = letter + ':\\'
          return (await stat(root).catch(() => null))?.isDirectory() ? { name: root, path: root } : null
        }))
        places.push(...drives.filter(Boolean))
      }
      return { directory, parent: parent === directory ? null : parent, children, places }
    },
    'directories.create': async input => {
      if (account.phase !== 'authenticated') throw Error('请先登录再浏览目录。')
      const { directory, name } = input ?? {}
      if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.length > 4096) {
        throw Error('请填写本地目录的绝对路径。')
      }
      if (!validFolderName(name)) {
        throw Error('请输入有效的文件夹名称。')
      }
      const folder = path.join(directory, name)
      try { await mkdir(folder) }
      catch (error) {
        if (error.code === 'EEXIST') throw Error('同名文件或文件夹已存在。')
        throw Error('无法新建文件夹，请检查目录权限。')
      }
      return { directory: folder }
    },
    'project.link': async input => {
      const project = projects.find(p => p.id === input?.projectId)
      if (account.phase !== 'authenticated' || !project) throw new SyncError('link_input', '请先登录并选择项目。')
      if (typeof input.localDir !== 'string' || !path.isAbsolute(input.localDir) || input.localDir.length > 4096) {
        throw new SyncError('link_input', '请填写本地目录的绝对路径。')
      }
      const localDir = path.resolve(input.localDir)
      const info = await lstat(localDir).catch(() => null)
      if (!info?.isDirectory() || info.isSymbolicLink()) throw new SyncError('link_input', '请选择一个有效的本地文件夹。')
      return runOperation('switch', 'switching', async ({ update, range }) => {
        const startSync = input?.startSync === true
        update({ phase: 'switching', percent: 20 })
        await setSettings({ enabled: false })
        await stop()
        await setSettings({ projectUrl: project.url, localDir, enabled: startSync })
        if (startSync) {
          update({ phase: 'starting_sync', percent: 45 })
          await start(undefined, range(45, 95, 'starting_sync'))
        }
        await saveBinding(project, localDir)
        update({ phase: 'switching', percent: 100 })
        return snapshot()
      })
    },
    'project.bind': async input => {
      const project = projects.find(p => p.id === input?.projectId)
      if (account.phase !== 'authenticated' || !project) throw Error('请先登录并选择项目。')
      if (typeof input.localDir !== 'string' || !path.isAbsolute(input.localDir) || input.localDir.length > 4096) throw Error('请填写本地目录的绝对路径。')
      const localDir = path.resolve(input.localDir)
      await assertLocalDirEmpty(localDir, 'pull_not_empty')
      return runOperation('pull', 'connecting', async ({ update, range }) => {
        await setSettings({ enabled: false })
        await stop()
        let current, remote
        try {
          update({ phase: 'connecting', percent: 8 })
          current = await open(await sessionPath())
          remote = new Remote(current.context, project.url)
          const pullOptions = input.overwrite === true ? { overwrite: true } : { skipExisting: true }
          await pull(remote, localDir, { ...pullOptions, onProgress: range(12, 78, 'pulling') })
        } finally { await remote?.close(); await current?.close() }
        await setSettings({ projectUrl: project.url, localDir, enabled: true })
        update({ phase: 'starting_sync', percent: 80, detail: null })
        await start(undefined, range(80, 96, 'starting_sync'))
        await saveBinding(project, localDir)
        update({ phase: 'starting_sync', percent: 100, detail: null })
        return snapshot()
      })
    },
    'binding.history': async input => {
      if (account.phase !== 'authenticated') throw new SyncError('history_signin', 'Sign in to view binding history.')
      if (input?.prune === true) await pruneBindings(site, projects)
      const list = await listBindings(site, projects, await config())
      return input?.onlyAvailable === true ? list.filter(item => item.available) : list
    },
    'binding.useHistory': async input => {
      if (account.phase !== 'authenticated') throw new SyncError('history_signin', 'Sign in to use binding history.')
      const previous = await config()
      const entry = (await listBindings(site, projects, previous)).find(item => item.id === input?.id)
      if (!entry?.available) throw new SyncError('history_unavailable', 'The project or local folder is unavailable.')
      if (entry.current) return snapshot()
      return runOperation('switch', 'switching', async ({ update, range }) => {
        const resume = Boolean(previous.enabled)
        const oldBinding = { projectUrl: previous.projectUrl || '', localDir: previous.localDir || '' }
        update({ phase: 'switching', percent: 15 })
        await setSettings({ enabled: false })
        await stop()
        try {
          update({ phase: 'switching', percent: 35 })
          await setSettings({ projectUrl: entry.projectUrl, localDir: entry.localDir })
          if (resume) {
            update({ phase: 'starting_sync', percent: 45 })
            await start(undefined, range(45, 95, 'starting_sync'))
            await setSettings({ enabled: true })
          }
        } catch {
          await stop()
          await setSettings(oldBinding)
          if (resume) {
            try { await start(); await setSettings({ enabled: true }) }
            catch { await stop(); throw new SyncError('history_switch', 'Could not switch bindings. The previous binding was restored with sync stopped.') }
          }
          throw new SyncError('history_switch', 'Could not switch bindings. The previous binding was restored.')
        }
        await saveBinding(projects.find(project => project.url === entry.projectUrl), entry.localDir)
        update({ phase: 'switching', percent: 100 })
        return snapshot()
      })
    },
    'project.renameBound': async input => {
      const settings = await config()
      const project = projects.find(item => item.url === settings.projectUrl)
      if (account.phase !== 'authenticated' || !project || input?.projectUrl !== project.url ||
          input?.localDir !== settings.localDir || !path.isAbsolute(settings.localDir || '')) {
        throw new SyncError('rename_input', 'The binding changed. Reopen the rename dialog.')
      }
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!validFolderName(name) || name.length > 100) {
        throw new SyncError('rename_input', 'Enter a name of up to 100 characters that is also valid as a folder name.')
      }
      const from = path.resolve(settings.localDir)
      const parent = path.dirname(from)
      if (from === parent) throw new SyncError('rename_input', 'A drive or filesystem root cannot be renamed.')
      const to = path.join(parent, name)
      const move = from !== to
      await checkFolderMove(from, to)
      if (!move && project.name === name) return { app: await snapshot(), warning: null }
      return runOperation('rename', 'renaming', async ({ update, range }) => {
        update({ phase: 'connecting', percent: 12 })
        const current = await open(await sessionPath())
        let warning = null, moved = false, remoteConfirmed = false, resume = false
        try {
          const latest = (await projectsFrom(current.context, site)).find(item => item.id === project.id)
          if (!latest) throw new SyncError('rename_input', 'The bound project is no longer available.')
          resume = Boolean(settings.enabled)
          update({ phase: 'renaming', percent: 28 })
          await setSettings({ enabled: false })
          await stop()
          if (move) {
            await checkFolderMove(from, to)
            try { await rename(from, to) }
            catch { throw new SyncError('rename_input', 'Could not rename the local folder. Close applications using it and try again.') }
            moved = true
            await setSettings({ localDir: to })
          }
          update({ phase: 'renaming', percent: 55 })
          if (latest.name !== name) {
            try { await renameRemote(current.context, project.url, name) }
            catch (error) {
              if (error.code !== 'rename_uncertain') throw error
              const verified = (await projectsFrom(current.context, site).catch(() => [])).find(item => item.id === project.id)
              if (verified?.name !== name) {
                warning = 'The remote rename is unconfirmed. Check the project name online before resuming sync.'
                resume = false
              }
            }
          }
          if (!warning) remoteConfirmed = true
          if (remoteConfirmed) projects = projects.map(item => item.id === project.id ? { ...item, name } : item)
          update({ phase: 'renaming', percent: 75 })
          if (moved) {
            const previous = await readFile(bindingStateFile(project.url, from), 'utf8').catch(error => {
              if (error.code !== 'ENOENT') throw error
              return null
            })
            const state = previous && JSON.parse(previous)
            const baseline = state?.root === from ? state.baseline : {}
            await savePrivate(bindingStateFile(project.url, to), { root: to, baseline })
          }
        } catch (error) {
          if (remoteConfirmed || warning) {
            resume = false
            warning = 'The folder was renamed, but sync could not be restored. Check the binding before starting sync.'
          } else if (moved) {
            try {
              await checkFolderMove(to, from)
              await rename(to, from)
              await setSettings({ localDir: from })
            } catch {
              resume = false
              warning = 'The remote rename failed and the local folder could not be restored automatically. Check the saved folder path.'
            }
          }
          if (!warning) {
            if (resume) {
              try { await start(); await setSettings({ enabled: true }) }
              catch { await stop(); throw new SyncError('rename_input', 'Rename failed. Sync could not be restarted.') }
            }
            if (error.code === 'rename_rejected') throw new SyncError('rename_input', error.message)
            throw error
          }
        } finally { await current.close().catch(() => {}) }
        if (resume) {
          update({ phase: 'starting_sync', percent: 80 })
          try { await start(undefined, range(80, 96, 'starting_sync')); await setSettings({ enabled: true }) }
          catch {
            await stop()
            warning = 'The names were updated, but sync could not restart. Click Start Sync to retry.'
          }
        }
        const finalDir = (await config()).localDir
        if (finalDir === to) await saveBinding(projects.find(item => item.id === project.id), to, move ? from : undefined)
        update({ phase: 'renaming', percent: 100 })
        return { app: await snapshot(), warning }
      })
    },
    'project.uploadPreview': async input => {
      uploadPlan = null
      if (account.phase !== 'authenticated') throw new SyncError('upload_login', '请先登录所选站点。')
      return runOperation('preview', 'scanning', async ({ update }) => {
        if (typeof input?.localDir !== 'string' || !path.isAbsolute(input.localDir) || input.localDir.length > 4096) {
          throw new SyncError('upload_input', '请选择要新建项目的本地目录。')
        }
        const root = path.resolve(input.localDir)
        await assertLocalDirEmpty(root, 'upload_input')
        const requestedName = typeof input?.name === 'string' ? input.name.trim() : ''
        if (requestedName && projects.some(item => item.name.trim().toLowerCase() === requestedName.toLowerCase())) {
          throw new SyncError('upload_input', '远端已存在同名项目，目标项目不是空文件夹。')
        }
        const plan = await planUpload(root, { allowEmpty: true })
        const token = randomUUID()
        uploadPlan = { ...plan, token }
        update({ phase: 'scanning', percent: 100, completed: 1, total: 1, determinate: true })
        return { token, root: plan.root, name: requestedName || path.basename(plan.root), files: ['main.tex'], bytes: 0, starter: true }
      })
    },
    'project.upload': async input => {
      if (account.phase !== 'authenticated') throw new SyncError('upload_login', '请先登录所选站点。')
      const plan = uploadPlan
      if (!plan || plan.token !== input?.token) throw new SyncError('upload_input', '请重新预览要新建的项目目录。')
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!name || name.length > 100 || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) {
        throw new SyncError('upload_input', '项目名称须为 1 到 100 个字符，且不能包含文件名保留字符。')
      }
      await assertLocalDirEmpty(plan.root, 'upload_input')
      if (projects.some(item => item.name.trim().toLowerCase() === name.toLowerCase())) {
        throw new SyncError('upload_input', '远端已存在同名项目，目标项目不是空文件夹。')
      }
      uploadPlan = null
      return runOperation('create', 'packaging', async ({ update, range }) => {
        const zip = await buildProjectZip(plan, {
          onProgress: event => {
            if (event.phase === 'compressing') {
              update({ phase: 'packaging', percent: 26, completed: event.total, total: event.total, detail: null })
            } else {
              range(5, 24, 'packaging')(event)
            }
          }
        })
        update({ phase: 'uploading', percent: 30, completed: 0, total: 0, detail: null })
        const current = await open(await sessionPath())
        let project
        try {
          project = await upload(current.context, name, zip, site, {
            onProgress: event => {
              if (event.phase === 'authenticating') update({ phase: 'uploading', percent: 34 })
              else if (event.phase === 'uploading') update({ phase: 'uploading', percent: 45 })
              else if (event.phase === 'uploaded') update({ phase: 'uploading', percent: 72 })
            }
          })
        } finally { await current.close().catch(() => {}) }
        projects = [...projects.filter(p => p.id !== project.id), project].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
        account = { ...account, message: `已登录 · ${projects.length} 个项目` }
        let warning
        try {
          await setSettings({ enabled: false })
          await stop()
          if (plan.starter) {
            update({ phase: 'pulling', percent: 75 })
            const connection = await open(await sessionPath())
            let remote
            try {
              remote = new Remote(connection.context, project.url)
              await pull(remote, plan.root, { skipExisting: true, onProgress: range(75, 84, 'pulling') })
            } finally { await remote?.close(); await connection.close() }
          }
          await setSettings({ projectUrl: project.url, localDir: plan.root })
          update({ phase: 'starting_sync', percent: 85, detail: null })
          await start(plan.starter ? ['main.tex'] : plan.files.filter(file => SYNC_DOC_RE.test(file.name)).map(file => file.name), range(85, 98, 'starting_sync'))
          await setSettings({ enabled: true })
        } catch (error) {
          await stop()
          warning = error.code === 'import_documents'
            ? '项目已创建，但导入后的 TeX 路径与本地不一致，同步未启动。请核对远端文件结构。'
            : '项目已创建，但自动同步未启动。请检查网络和目录权限后，对已创建的项目手动绑定。'
        }
        const binding = await config()
        if (binding.projectUrl === project.url && binding.localDir === plan.root) await saveBinding(project, plan.root)
        update({ phase: 'starting_sync', percent: 100, detail: null })
        return { app: await snapshot(), project, warning: warning ?? null }
      })
    },
    'sync.start': async () => runOperation('sync_start', 'starting_sync', async ({ update, range }) => {
      await start(undefined, range(10, 96, 'starting_sync'))
      await setSettings({ enabled: true })
      update({ phase: 'starting_sync', percent: 100, detail: null })
      return snapshot()
    }),
    'sync.stop': async () => { await setSettings({ enabled: false }); await stop(); return snapshot() },
    'sync.resolveDeletion': async input => {
      if (!engine || typeof input?.id !== 'string' || !['keep', 'remove'].includes(input.decision)) {
        throw new SyncError('delete_decision', 'This deletion request is no longer current.')
      }
      let result
      const settings = await config()
      try { result = await engine.resolveDeletion(input.id, input.decision === 'remove') }
      catch (error) { throw new SyncError('delete_decision', error.message) }
      if (result.root) {
        await setSettings({ enabled: false })
        await stop()
        if (result.removed) {
          await forgetBinding(settings.projectUrl, settings.localDir).catch(() => {})
          await setSettings({ projectUrl: '', localDir: '' })
          projects = projects.filter(project => project.url !== settings.projectUrl)
        }
      }
      return { app: await snapshot(), ...result }
    },
    'project.files': async () => {
      const settings = await config()
      if (!settings.localDir || !path.isAbsolute(settings.localDir)) return { root: '', entries: [], truncated: false }
      const root = path.resolve(settings.localDir)
      const info = await stat(root).catch(() => null)
      if (!info?.isDirectory()) return { root, entries: [], truncated: false }
      return listProjectTree(root)
    },
    'project.readFile': async input => {
      const settings = await config()
      if (!settings.localDir || !path.isAbsolute(settings.localDir)) throw new SyncError('file_input', '尚未绑定本地目录。')
      const rel = typeof input?.path === 'string' ? input.path : ''
      const content = await readLocal(path.resolve(settings.localDir), rel)
      return { path: rel, content }
    },
    'project.saveFile': async input => {
      const settings = await config()
      if (!settings.localDir || !path.isAbsolute(settings.localDir)) throw new SyncError('file_input', '尚未绑定本地目录。')
      const rel = typeof input?.path === 'string' ? input.path : ''
      if (typeof input?.content !== 'string' || Buffer.byteLength(input.content) > 2 * 1024 * 1024) {
        throw new SyncError('file_input', '仅支持保存不超过 2 MiB 的 UTF-8 文本文件。')
      }
      const root = path.resolve(settings.localDir)
      const file = localPath(root, rel)
      let current = root
      for (const part of rel.split('/')) {
        current = path.join(current, part)
        if ((await lstat(current)).isSymbolicLink()) throw new SyncError('symlink', '不跟随稿件目录中的符号链接。')
      }
      const info = await lstat(file)
      if (!info.isFile()) throw new SyncError('file_input', '目标不是普通文件。')
      await writeFile(file, input.content, 'utf8')
      return { path: rel, saved: true }
    },
    'project.openFile': async input => {
      const settings = await config()
      if (!settings.localDir || !path.isAbsolute(settings.localDir)) throw new SyncError('file_input', '尚未绑定本地目录。')
      const rel = typeof input?.path === 'string' ? input.path : ''
      const root = path.resolve(settings.localDir)
      const fullPath = localPath(root, rel)
      const info = await lstat(fullPath).catch(() => null)
      if (!info?.isFile() || info.isSymbolicLink()) throw new SyncError('file_input', '文件不存在或无法打开。')
      if (!orca.host?.has) {
        return { opened: 'remote', path: rel, fullPath }
      }
      await openInOrcaEditor(orca, fullPath, root)
      return { opened: 'host', path: rel, fullPath }
    },
    'project.deleteLocal': async input => {
      const settings = await config()
      const project = projects.find(item => item.url === settings.projectUrl)
      if (account.phase !== 'authenticated' || !project || !settings.localDir || !path.isAbsolute(settings.localDir)) {
        throw new SyncError('delete_input', '尚未绑定可删除的项目目录。')
      }
      if ((input?.projectUrl && input.projectUrl !== project.url) || (input?.localDir && input.localDir !== settings.localDir)) {
        throw new SyncError('delete_input', '绑定已变化，请刷新后重试。')
      }
      const root = path.resolve(settings.localDir)
      if (root === path.dirname(root)) throw new SyncError('delete_input', '不能删除磁盘或系统根目录。')
      const info = await lstat(root).catch(() => null)
      if (!info?.isDirectory() || info.isSymbolicLink()) throw new SyncError('delete_input', '本地绑定目录不存在或不是普通文件夹。')
      const worktreeLink = await lstat(path.join(root, '.git')).catch(() => null)
      if (worktreeLink?.isFile()) throw new SyncError('delete_input', '请先在 Git 或 Orca 中移除该 worktree，再删除目录。')
      await setSettings({ enabled: false })
      await stop()
      const recoveryPath = await quarantine(root)
      const id = randomUUID()
      manualDeletion = { id, projectUrl: project.url, projectName: project.name, localDir: root, recoveryPath }
      return {
        app: await snapshot(),
        recoveryPath,
        deletion: { id, manual: true, side: 'local', relative: '', projectName: project.name, localDir: root, recoveryPath }
      }
    },
    'project.resolveManualDeletion': async input => {
      const pending = manualDeletion
      if (!pending || pending.id !== input?.id || !['keep', 'remove'].includes(input?.decision)) {
        throw new SyncError('delete_decision', '此删除请求已失效。')
      }
      manualDeletion = null
      let removed = false
      if (input.decision === 'remove') {
        const current = await open(await sessionPath(new URL(pending.projectUrl).origin))
        let remote
        try {
          remote = new Remote(current.context, pending.projectUrl)
          await remote.trashProject()
          removed = true
        } catch (error) {
          throw new SyncError('delete_decision', error.message || '远端服务未确认删除。')
        } finally {
          await remote?.close()
          await current.close()
        }
        projects = projects.filter(item => item.url !== pending.projectUrl)
      }
      await forgetBinding(pending.projectUrl, pending.localDir).catch(() => {})
      await setSettings({ projectUrl: '', localDir: '', enabled: false })
      return { app: await snapshot(), removed, recoveryPath: pending.recoveryPath }
    },
    'sync.status': snapshot,
    'host.list': async () => { throw Error('当前环境不支持远程主机路由配置。') },
    'host.select': async () => { throw Error('当前环境不支持远程主机路由配置。') },
    'host.configure': async () => { throw Error('当前环境不支持远程主机路由配置。') },
    'host.test': async () => { throw Error('当前环境不支持远程主机路由配置。') },
    'host.remove': async () => { throw Error('当前环境不支持远程主机路由配置。') }
  }
  const hostManagementMethods = new Set(['host.list', 'host.select', 'host.configure', 'host.test', 'host.remove'])
  const workspaceMeta = workspace => ({
    id: workspace.id,
    name: workspace.name,
    path: workspace.path,
    host: workspace.host,
    hostId: workspace.hostId,
    remote: Boolean(workspace.target || (workspace.hostId && workspace.hostId !== 'local')),
    unconfigured: Boolean(workspace.unconfigured),
    target: workspace.target
      ? {
          sshHost: workspace.target.sshHost,
          sshPort: workspace.target.sshPort ?? null,
          label: workspace.target.label ?? '',
          port: workspace.target.port,
          node: workspace.target.node,
          bridge: workspace.target.bridge
        }
      : null,
    routing: workspace.routing || { mode: 'auto', selectedServer: '', servers: [] }
  })
  for (const [name, fn] of Object.entries(actions)) orca.panels.handle(name, async request => {
    let input = request
    let workspace
    if (workspaceRouter) {
      try { workspace = await workspaceRouter.resolve() }
      catch (error) { return { ok: false, error: error.message } }
      if (name !== 'app.status' && !hostManagementMethods.has(name) && request?.workspaceId !== workspace.id) {
        return { ok: false, error: '工作区已切换，请等待面板加载后重试。' }
      }
      input = request?.input ?? undefined
      if (hostManagementMethods.has(name)) {
        try {
          if (name === 'host.list') {
            return { ok: true, value: { ...(await workspaceRouter.listConfig()), activeHostId: workspace.hostId } }
          }
          if (name === 'host.select') {
            return { ok: true, value: await workspaceRouter.selectMode(input) }
          }
          if (name === 'host.configure') {
            return { ok: true, value: await workspaceRouter.configureHost(workspace.hostId, input) }
          }
          if (name === 'host.test') {
            return { ok: true, value: await workspaceRouter.testTarget(input) }
          }
          if (name === 'host.remove') {
            const hostId = input?.unbindWorkspace ? workspace.hostId : input?.hostId
            return { ok: true, value: await workspaceRouter.removeHost(hostId, input?.serverId) }
          }
        } catch (error) {
          return { ok: false, error: error.message }
        }
      }
      if (workspace.unconfigured) {
        if (name === 'app.status') {
          return {
            ok: true,
            value: {
              site,
              account: { phase: 'unconfigured', message: '当前远程主机尚未配置 latex-sync 服务。' },
              projects: [],
              binding: { localDir: '', projectUrl: '' },
              sync: { running: false, files: {}, progress: null },
              operation: null,
              workspace: workspaceMeta(workspace)
            }
          }
        }
        return { ok: false, error: '当前远程主机尚未配置 latex-sync 服务。' }
      }
      if (workspace.target) {
        const result = await workspaceRouter.request(workspace.target, name, input)
        if (result.ok && name === 'app.status') {
          return { ...result, value: { ...result.value, workspace: workspaceMeta(workspace) } }
        }
        if (result.ok && name === 'project.openFile' && result.value?.fullPath) {
          try {
            await openInOrcaEditor(orca, result.value.fullPath, null, workspace.id)
            return { ok: true, value: { ...result.value, opened: 'host' } }
          } catch (error) {
            return { ok: false, error: error.message }
          }
        }
        return result
      }
    }
    const run = async () => {
    try {
      const value = await fn(input)
      if (workspace && name === 'app.status') {
        return { ok: true, value: { ...value, workspace: workspaceMeta(workspace) } }
      }
      return { ok: true, value }
    }
    catch (error) {
      const safeMessages = ['请填写本地目录的绝对路径。', '请先登录并选择项目。', '请先登录再浏览目录。', '无法读取此目录，请检查访问权限或选择其他目录。', '请输入有效的文件夹名称。', '同名文件或文件夹已存在。', '无法新建文件夹，请检查目录权限。', '登录窗口已关闭。', '登录窗口已关闭，请重新登录。']
      const explicitError = error instanceof SyncError && /^(upload_|rename_|delete_|history_|file_|pull_|link_|site_)/.test(error.code)
      return { ok: false, error: safeMessages.includes(error.message) || explicitError ? error.message : '操作未完成，请检查网络、登录状态或目录权限后重试。' }
    }
    }
    // Browser keyboard input must not wait behind screenshots or network probes.
    return ['auth.input', 'app.status'].includes(name) ? run() : serial(run)
  })
  const subscription = orca.settings.onDidChange(() => {
    if (internal) return
    clearTimeout(settingsTimer)
    settingsTimer = setTimeout(() => { void serial(async () => { if ((await config()).enabled) await start(); else await stop() }).catch(() => {}) }, 200)
  })
  return {
    bootstrap: () => serial(async () => {
      customSites = await loadCustomSites().catch(() => [])
      const settings = await config()
      if (typeof settings.site === 'string') {
        try {
          const savedSite = normalizeSiteOrigin(settings.site)
          if (isKnownSite(savedSite)) site = savedSite
        } catch { /* Fall back to default site. */ }
      }
      await refresh()
      if (settings.enabled) await start().catch(() => {})
    }),
    dispose: async () => { clearTimeout(settingsTimer); subscription?.dispose(); workspaceRouter?.close(); await tail; await flow?.close(); await stop() }
  }
}

export default function activate(orca) {
  const controller = createController(orca, { workspaceRouter: createWorkspaceRouter(orca) })
  dispose = controller.dispose
  // A slow project lookup must not delay Orca's worker-ready handshake.
  void controller.bootstrap().catch(error => console.warn('初始化同步服务失败：', error.code || error.name))
}
export async function deactivate() { await dispose?.().catch(() => {}) }
