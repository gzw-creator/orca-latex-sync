import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, readFile, rm } from 'node:fs/promises'
import { SITE, OVERLEAF, SITE_NAMES, defaultSession, openSession, readSession, savePrivate, stateDir, projectId, normalizeSiteOrigin, registerCustomSite, unregisterCustomSite, isKnownSite, siteDisplayName, loadCustomSites, saveCustomSites } from './session.mjs'
import { OverleafRemote, SyncError, SYNC_DOC_RE } from './remote.mjs'
import { planUpload, buildProjectZip, importProject } from './project-upload.mjs'
import { SyncEngine, initializeLocal } from './sync.mjs'
import { LoginFlow } from './login-flow.mjs'
import { listProjects, renameProject } from './projects.mjs'
import { createWorkspaceRouter } from './workspace-routing.mjs'
import { planForceSync, applyForceSync } from './force-sync.mjs'
import { bindingStateFile, forgetBinding, listBindings, pruneBindings, rememberBinding } from './binding-history.mjs'
import { createLocalFs } from './fs-adapter.mjs'

let dispose
const execFileAsync = promisify(execFile)

async function resolveOrcaCli() {
  const bundled = path.join(path.dirname(process.execPath), 'resources', 'bin', process.platform === 'win32' ? 'orca.exe' : 'orca')
  try {
    await access(bundled)
    return bundled
  } catch {
    return 'orca'
  }
}

async function assertDirEmpty(fs, directory, code = 'upload_input') {
  const empty = await fs.isDirEmpty(directory)
  if (!empty) throw new SyncError(code, '本地目标目录不是空文件夹。')
}

function validFolderName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 && name.trim() === name
    && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !name.endsWith('.')
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
}

async function checkFolderMove(fs, from, to) {
  const source = await fs.lstat(from)
  if (!source.isDirectory) throw new SyncError('rename_input', 'The bound path must be a regular folder.')
  if (from === to) return
  const worktreeLink = await fs.lstat(fs.join(from, '.git')).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (worktreeLink?.isFile) throw new SyncError('rename_input', 'Move this linked Git worktree in Git or Orca first, then bind its new folder.')
  const target = await fs.lstat(to).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  const sameWindowsFolder = target && !fs.isRemote && process.platform === 'win32' && from.toLowerCase() === to.toLowerCase()
    && source.dev === target.dev && source.ino === target.ino
  if (target && !sameWindowsFolder) throw new SyncError('rename_input', 'A file or folder already exists at the new path.')
}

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

async function waitForMatchingWorkspaces(orca, fullPath, attempts = 6, delayMs = 150) {
  for (let i = 0; i < attempts; i++) {
    const matches = await findMatchingWorkspaces(orca, fullPath)
    if (matches.length) return matches
    if (i + 1 < attempts) await new Promise(resolve => setTimeout(resolve, delayMs))
  }
  return []
}

async function registerLocalFolderInOrca(orca, folderPath) {
  const cli = await resolveOrcaCli()
  const { ELECTRON_RUN_AS_NODE: _ignored, ...cleanEnv } = process.env
  await execFileAsync(cli, ['repo', 'add', '--path', path.resolve(folderPath), '--kind', 'folder', '--json'], {
    env: cleanEnv,
    timeout: 15000,
    windowsHide: true
  })
}

async function openInOrcaEditor(orca, fullPath, boundRoot, fallbackWorkspace, isRemote) {
  if (!orca.host?.has || !orca.host.has('editor.open')) {
    throw new SyncError('file_open', '当前环境不支持在 Orca 标签页中打开文件。')
  }
  const tryOpenMatches = async matches => {
    let err
    for (const { ws, norm } of matches) {
      const relPath = String(fullPath).replaceAll('\\', '/').slice(norm.length + 1)
      const attempts = relPath ? [{ workspaceId: ws.id, path: relPath }, { workspaceId: ws.id, path: fullPath }] : [{ workspaceId: ws.id, path: fullPath }]
      for (const params of attempts) {
        try {
          await orca.host.call('editor.open', params)
          return params
        } catch (error) {
          err = error
        }
      }
    }
    return { err }
  }

  let matches = isRemote ? [] : await findMatchingWorkspaces(orca, fullPath)
  if (!matches.length && fallbackWorkspace?.id && fallbackWorkspace?.path) {
    const norm = normalizeFsPath(fallbackWorkspace.path)
    const targetNorm = normalizeFsPath(fullPath)
    if (targetNorm === norm || targetNorm.startsWith(norm + '/')) {
      matches = [{ ws: { id: fallbackWorkspace.id, path: fallbackWorkspace.path }, norm }]
    }
  }
  let outcome = matches.length ? await tryOpenMatches(matches) : {}
  if (outcome.workspaceId) return outcome

  // For local folders not yet registered in Orca, add as a folder workspace via the native Orca CLI launcher.
  if (!isRemote && boundRoot && path.isAbsolute(boundRoot)) {
    try {
      await registerLocalFolderInOrca(orca, boundRoot)
      matches = await waitForMatchingWorkspaces(orca, fullPath)
      if (matches.length) {
        outcome = await tryOpenMatches(matches)
        if (outcome.workspaceId) return outcome
      }
    } catch (error) {
      orca.log?.(`orca repo add failed for ${boundRoot}: ${error?.message || 'unknown'}`)
    }
  }

  const contextId = fallbackWorkspace?.id || (await orca.host.call('workspace.readContext').catch(() => null))?.workspaceId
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
  throw new SyncError('file_open', '无法在 Orca 新标签页打开该文件，请确认文件存在且目录位于当前工作区。')
}

async function readRemoteBindings() {
  try {
    const data = JSON.parse(await readFile(path.join(stateDir(), 'host-bindings.json'), 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    return {}
  }
}

async function writeRemoteBinding(hostKey, patch) {
  const all = await readRemoteBindings()
  all[hostKey] = { ...(all[hostKey] || { localDir: '', projectUrl: '', enabled: false }), ...patch }
  await savePrivate(path.join(stateDir(), 'host-bindings.json'), all)
  return all[hostKey]
}

export function createController(orca, { open = openSession, Login = LoginFlow, projectsFrom = listProjects, Remote = OverleafRemote, Engine = SyncEngine, pull = initializeLocal, upload = importProject, renameRemote = renameProject, workspaceRouter, localFs = createLocalFs() } = {}) {
  const runners = new Map() // hostKey -> { engine, connection, activeKey }
  const remoteResume = new Map()
  let flow, settingsTimer
  let account = { phase: 'unknown', message: '正在检查登录状态…' }
  let projects = []
  let customSites = []
  let uploadPlan
  let forcePreview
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
  const fsForWorkspace = workspace => (workspace?.target && workspaceRouter?.createFs) ? workspaceRouter.createFs(workspace.target) : localFs
  const getHostBinding = async fs => {
    if (!fs.isRemote) {
      const settings = await config()
      return { localDir: settings.localDir || '', projectUrl: settings.projectUrl || '', enabled: Boolean(settings.enabled) }
    }
    const all = await readRemoteBindings()
    const entry = all[fs.hostKey] || {}
    return { localDir: entry.localDir || '', projectUrl: entry.projectUrl || '', enabled: Boolean(entry.enabled) }
  }
  const setHostBinding = async (fs, patch) => {
    if (!fs.isRemote) {
      internal = true
      try { for (const [name, value] of Object.entries(patch)) await orca.settings.set(name, value) }
      finally { internal = false }
      return
    }
    await writeRemoteBinding(fs.hostKey, patch)
  }
  const setGlobalSettings = async values => {
    internal = true
    try { for (const [name, value] of Object.entries(values)) await orca.settings.set(name, value) }
    finally { internal = false }
  }
  const keyFor = (binding, settings) => JSON.stringify([binding.localDir, binding.projectUrl, settings.sessionFile, settings.overleafSessionFile])
  const snapshot = async (fs = localFs) => {
    const binding = await getHostBinding(fs)
    const runner = runners.get(fs.hostKey)
    return {
      site, customSites: [...customSites], account, projects,
      binding,
      sync: runner?.engine?.snapshot() || { running: false, files: {}, progress: null },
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
      operation = { ...operation, ...patch, percent: nextPercent }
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
  const stopHost = async (hostKey = 'local') => {
    const runner = runners.get(hostKey)
    if (!runner) return
    runners.delete(hostKey)
    await runner.engine?.stop().catch(() => {})
    await runner.connection?.close().catch(() => {})
  }
  const stopAll = async () => {
    for (const hostKey of [...runners.keys()]) await stopHost(hostKey)
  }
  const saveBinding = (project, localDir, previousDir, hostKey = 'local') => rememberBinding(project, localDir, previousDir, hostKey).catch(error => {
    console.warn('Could not save binding history:', error.code || error.name)
  })
  const syncRemoteRename = async (fs, url, rawName, previousName) => {
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (!name) return
    projects = projects.map(item => item.url === url ? { ...item, name } : item)
    const binding = await getHostBinding(fs)
    if (binding.projectUrl !== url || !binding.localDir || !fs.isAbsolute(binding.localDir)) return
    const from = fs.resolve(binding.localDir)
    const parent = fs.dirname(from)
    if (from === parent || !validFolderName(name) || name.length > 100) return
    const currentBase = fs.basename(from)
    const matchesPrevious = !previousName
      || currentBase === previousName
      || (!fs.isRemote && process.platform === 'win32' && currentBase.toLowerCase() === previousName.toLowerCase())
    const to = fs.join(parent, name)
    if (!matchesPrevious || from === to) {
      await saveBinding(projects.find(item => item.url === url), from, undefined, fs.hostKey)
      return
    }
    try { await checkFolderMove(fs, from, to) } catch { return }
    const resume = Boolean(binding.enabled)
    await setHostBinding(fs, { enabled: false })
    await stopHost(fs.hostKey)
    try {
      await checkFolderMove(fs, from, to)
      await fs.rename(from, to)
      await setHostBinding(fs, { localDir: to })
      const previous = await readFile(bindingStateFile(url, from, fs.hostKey), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      const state = previous && JSON.parse(previous)
      const baseline = state?.root === from ? state.baseline : {}
      await savePrivate(bindingStateFile(url, to, fs.hostKey), { root: to, baseline })
      await saveBinding(projects.find(item => item.url === url), to, from, fs.hostKey)
    } catch { /* Keep original path if rename fails. */ }
    if (resume) {
      try { await start(fs); await setHostBinding(fs, { enabled: true }) }
      catch { await stopHost(fs.hostKey) }
    }
  }
  const refresh = async (fs = localFs) => {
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
    const binding = await getHostBinding(fs)
    if (binding.projectUrl) {
      const prev = previousProjects.find(item => item.url === binding.projectUrl)
      const next = projects.find(item => item.url === binding.projectUrl)
      if (prev && next && prev.name !== next.name) {
        await syncRemoteRename(fs, next.url, next.name, prev.name)
      }
    }
    return snapshot(fs)
  }
  const start = async (fs = localFs, expectedDocs, onProgress) => {
    const settings = await config()
    const binding = await getHostBinding(fs)
    const activeKey = keyFor(binding, settings)
    const existing = runners.get(fs.hostKey)
    if (existing?.engine && existing.activeKey === activeKey) return
    await stopHost(fs.hostKey)
    projectId(String(binding.projectUrl || ''))
    const origin = new URL(binding.projectUrl).origin
    if (!binding.localDir || !fs.isAbsolute(binding.localDir)) throw Error('请填写目录的绝对路径。')
    const root = fs.resolve(binding.localDir)
    const boundUrl = binding.projectUrl
    const connection = await open(await sessionPath(origin))
    const engine = new Engine({ root, remote: new Remote(connection.context, boundUrl), stateFile: bindingStateFile(boundUrl, root, fs.hostKey), fs })
    engine.on?.('remoteRename', ({ from, to }) => {
      void serial(() => syncRemoteRename(fs, boundUrl, to, from)).catch(() => {})
    })
    runners.set(fs.hostKey, { engine, connection, activeKey })
    try { await engine.start(expectedDocs, onProgress ? { onProgress } : undefined) }
    catch (e) { await stopHost(fs.hostKey); throw e }
  }
  const actions = {
    'app.status': async (_input, fs) => {
      const value = await snapshot(fs)
      if (fs.isRemote && value.binding.enabled && !runners.has(fs.hostKey) &&
          Date.now() >= (remoteResume.get(fs.hostKey) ?? 0)) {
        remoteResume.set(fs.hostKey, Infinity)
        void serial(async () => {
          if ((await getHostBinding(fs)).enabled) await start(fs)
        }).catch(() => {}).finally(() => {
          remoteResume.set(fs.hostKey, Date.now() + 30000)
        })
      }
      return value
    },
    'site.select': async (input, fs) => {
      let target
      try { target = normalizeSiteOrigin(input?.site) }
      catch (error) { throw new SyncError('site_input', error.message) }
      if (!Object.hasOwn(SITE_NAMES, target)) {
        registerCustomSite(target)
        if (!customSites.includes(target)) customSites = await saveCustomSites([...customSites, target])
      }
      if (site === target) return snapshot(fs)
      await flow?.close()
      flow = null
      uploadPlan = null
      await setGlobalSettings({ site: target })
      site = target
      projects = []
      return refresh(fs)
    },
    'site.addCustom': async (input, fs) => {
      let target
      try { target = normalizeSiteOrigin(input?.url) }
      catch (error) { throw new SyncError('site_input', error.message) }
      if (!Object.hasOwn(SITE_NAMES, target)) {
        registerCustomSite(target)
        if (!customSites.includes(target)) customSites = await saveCustomSites([...customSites, target])
      }
      await flow?.close()
      flow = null
      uploadPlan = null
      await setGlobalSettings({ site: target })
      site = target
      projects = []
      return refresh(fs)
    },
    'site.removeCustom': async (input, fs) => {
      const target = typeof input?.url === 'string' ? input.url.trim() : ''
      if (!target || Object.hasOwn(SITE_NAMES, target)) throw new SyncError('site_input', '内置站点不可删除。')
      customSites = await saveCustomSites(customSites.filter(item => item !== target))
      unregisterCustomSite(target)
      if (site === target) {
        await flow?.close()
        flow = null
        uploadPlan = null
        await setGlobalSettings({ site: SITE })
        site = SITE
        projects = []
        return refresh(fs)
      }
      return snapshot(fs)
    },
    'projects.refresh': (_input, fs) => refresh(fs),
    'auth.begin': async (_input, fs) => {
      uploadPlan = null
      if (!flow?.context) {
        const binding = await getHostBinding(fs)
        if (binding.projectUrl?.startsWith(site + '/')) {
          await setHostBinding(fs, { enabled: false })
          await stopHost(fs.hostKey)
        }
        flow = new Login({ sessionFile: await sessionPath(), site })
      }
      account = { phase: 'waiting', message: '请在临时官网窗口完成登录。' }
      const value = await flow.begin()
      if (value.phase === 'authenticated') { flow = null; return { ...value, app: await refresh(fs) } }
      return value
    },
    'auth.poll': async (input, fs) => {
      if (!flow) throw Error('登录窗口已关闭，请重新登录。')
      const value = await flow.poll(input?.flowId)
      if (value.phase === 'authenticated') { flow = null; return { ...value, app: await refresh(fs) } }
      return value
    },
    'auth.input': input => {
      if (!flow) throw Error('登录窗口已关闭。')
      return flow.input(input)
    },
    'auth.cancel': async (_input, fs) => { await flow?.close(); flow = null; return refresh(fs) },
    'auth.logout': async (_input, fs) => {
      uploadPlan = null
      const binding = await getHostBinding(fs)
      if (binding.projectUrl?.startsWith(site + '/')) {
        await setHostBinding(fs, { enabled: false })
        await stopHost(fs.hostKey)
      }
      await flow?.close(); flow = null
      const file = await sessionPath()
      try { await readSession(file); await rm(file) } catch (e) { if (e.code !== 'ENOENT') throw Error('无法清除此插件会话，请检查会话文件权限。') }
      account = { phase: 'signed_out', message: '已退出此插件会话。' }; projects = []
      return snapshot(fs)
    },
    'directories.list': async (input, fs) => {
      if (account.phase !== 'authenticated') throw Error('请先登录再浏览目录。')
      const requested = input?.directory
      if (requested != null && (typeof requested !== 'string' || !fs.isAbsolute(requested) || requested.length > 4096)) {
        throw Error('请填写目录的绝对路径。')
      }
      return fs.listDir(requested)
    },
    'directories.create': async (input, fs) => {
      if (account.phase !== 'authenticated') throw Error('请先登录再浏览目录。')
      const { directory, name } = input ?? {}
      if (typeof directory !== 'string' || !fs.isAbsolute(directory) || directory.length > 4096) {
        throw Error('请填写目录的绝对路径。')
      }
      if (!validFolderName(name)) throw Error('请输入有效的文件夹名称。')
      const folder = fs.join(directory, name)
      try { await fs.mkdir(folder) }
      catch (error) {
        if (error.code === 'EEXIST') throw Error('同名文件或文件夹已存在。')
        throw Error('无法新建文件夹，请检查目录权限。')
      }
      return { directory: folder }
    },
    'project.bind': async (input, fs) => {
      const project = projects.find(p => p.id === input?.projectId)
      if (account.phase !== 'authenticated' || !project) throw Error('请先登录并选择项目。')
      if (typeof input.localDir !== 'string' || !fs.isAbsolute(input.localDir) || input.localDir.length > 4096) throw Error('请填写目录的绝对路径。')
      const localDir = fs.resolve(input.localDir)
      await assertDirEmpty(fs, localDir, 'pull_not_empty')
      return runOperation('pull', 'connecting', async ({ update, range }) => {
        await setHostBinding(fs, { enabled: false })
        await stopHost(fs.hostKey)
        let current, remote
        try {
          update({ phase: 'connecting', percent: 8 })
          current = await open(await sessionPath())
          remote = new Remote(current.context, project.url)
          const pullOptions = input.overwrite === true ? { overwrite: true } : { skipExisting: true }
          await pull(remote, localDir, { ...pullOptions, onProgress: range(12, 78, 'pulling'), fs })
        } finally { await remote?.close(); await current?.close() }
        await setHostBinding(fs, { projectUrl: project.url, localDir, enabled: true })
        update({ phase: 'starting_sync', percent: 80, detail: null })
        await start(fs, undefined, range(80, 96, 'starting_sync'))
        await saveBinding(project, localDir, undefined, fs.hostKey)
        update({ phase: 'starting_sync', percent: 100, detail: null })
        return snapshot(fs)
      })
    },
    'binding.history': async (input, fs) => {
      if (account.phase !== 'authenticated') throw new SyncError('history_signin', 'Sign in to view binding history.')
      if (input?.prune === true) await pruneBindings(site, projects, fs)
      const list = await listBindings(site, projects, await getHostBinding(fs), fs)
      return input?.onlyAvailable === true ? list.filter(item => item.available) : list
    },
    'binding.useHistory': async (input, fs) => {
      if (account.phase !== 'authenticated') throw new SyncError('history_signin', 'Sign in to use binding history.')
      const previous = await getHostBinding(fs)
      const entry = (await listBindings(site, projects, previous, fs)).find(item => item.id === input?.id)
      if (!entry?.available) throw new SyncError('history_unavailable', 'The project or local folder is unavailable.')
      if (entry.current) return snapshot(fs)
      return runOperation('switch', 'switching', async ({ update, range }) => {
        const resume = Boolean(previous.enabled)
        const oldBinding = { projectUrl: previous.projectUrl || '', localDir: previous.localDir || '' }
        update({ phase: 'switching', percent: 15 })
        await setHostBinding(fs, { enabled: false })
        await stopHost(fs.hostKey)
        try {
          update({ phase: 'switching', percent: 35 })
          await setHostBinding(fs, { projectUrl: entry.projectUrl, localDir: entry.localDir })
          if (resume) {
            update({ phase: 'starting_sync', percent: 45 })
            await start(fs, undefined, range(45, 95, 'starting_sync'))
            await setHostBinding(fs, { enabled: true })
          }
        } catch {
          await stopHost(fs.hostKey)
          await setHostBinding(fs, oldBinding)
          if (resume) {
            try { await start(fs); await setHostBinding(fs, { enabled: true }) }
            catch { await stopHost(fs.hostKey); throw new SyncError('history_switch', 'Could not switch bindings. The previous binding was restored with sync stopped.') }
          }
          throw new SyncError('history_switch', 'Could not switch bindings. The previous binding was restored.')
        }
        await saveBinding(projects.find(project => project.url === entry.projectUrl), entry.localDir, undefined, fs.hostKey)
        update({ phase: 'switching', percent: 100 })
        return snapshot(fs)
      })
    },
    'project.renameBound': async (input, fs) => {
      const binding = await getHostBinding(fs)
      const project = projects.find(item => item.url === binding.projectUrl)
      if (account.phase !== 'authenticated' || !project || input?.projectUrl !== project.url ||
          input?.localDir !== binding.localDir || !fs.isAbsolute(binding.localDir || '')) {
        throw new SyncError('rename_input', 'The binding changed. Reopen the rename dialog.')
      }
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!validFolderName(name) || name.length > 100) {
        throw new SyncError('rename_input', 'Enter a name of up to 100 characters that is also valid as a folder name.')
      }
      const from = fs.resolve(binding.localDir)
      const parent = fs.dirname(from)
      if (from === parent) throw new SyncError('rename_input', 'A drive or filesystem root cannot be renamed.')
      const to = fs.join(parent, name)
      const move = from !== to
      await checkFolderMove(fs, from, to)
      if (!move && project.name === name) return { app: await snapshot(fs), warning: null }
      return runOperation('rename', 'renaming', async ({ update, range }) => {
        update({ phase: 'connecting', percent: 12 })
        const current = await open(await sessionPath())
        let warning = null, moved = false, remoteConfirmed = false, resume = false
        try {
          const latest = (await projectsFrom(current.context, site)).find(item => item.id === project.id)
          if (!latest) throw new SyncError('rename_input', 'The bound project is no longer available.')
          resume = Boolean(binding.enabled)
          update({ phase: 'renaming', percent: 28 })
          await setHostBinding(fs, { enabled: false })
          await stopHost(fs.hostKey)
          if (move) {
            await checkFolderMove(fs, from, to)
            try { await fs.rename(from, to) }
            catch { throw new SyncError('rename_input', 'Could not rename the local folder. Close applications using it and try again.') }
            moved = true
            await setHostBinding(fs, { localDir: to })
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
            const previous = await readFile(bindingStateFile(project.url, from, fs.hostKey), 'utf8').catch(error => {
              if (error.code !== 'ENOENT') throw error
              return null
            })
            const state = previous && JSON.parse(previous)
            const baseline = state?.root === from ? state.baseline : {}
            await savePrivate(bindingStateFile(project.url, to, fs.hostKey), { root: to, baseline })
          }
        } catch (error) {
          if (remoteConfirmed || warning) {
            resume = false
            warning = 'The folder was renamed, but sync could not be restored. Check the binding before starting sync.'
          } else if (moved) {
            try {
              await checkFolderMove(fs, to, from)
              await fs.rename(to, from)
              await setHostBinding(fs, { localDir: from })
            } catch {
              resume = false
              warning = 'The remote rename failed and the local folder could not be restored automatically. Check the saved folder path.'
            }
          }
          if (!warning) {
            if (resume) {
              try { await start(fs); await setHostBinding(fs, { enabled: true }) }
              catch { await stopHost(fs.hostKey); throw new SyncError('rename_input', 'Rename failed. Sync could not be restarted.') }
            }
            if (error.code === 'rename_rejected') throw new SyncError('rename_input', error.message)
            throw error
          }
        } finally { await current.close().catch(() => {}) }
        if (resume) {
          update({ phase: 'starting_sync', percent: 80 })
          try { await start(fs, undefined, range(80, 96, 'starting_sync')); await setHostBinding(fs, { enabled: true }) }
          catch {
            await stopHost(fs.hostKey)
            warning = 'The names were updated, but sync could not restart. Click Start Sync to retry.'
          }
        }
        const finalDir = (await getHostBinding(fs)).localDir
        if (finalDir === to) await saveBinding(projects.find(item => item.id === project.id), to, move ? from : undefined, fs.hostKey)
        update({ phase: 'renaming', percent: 100 })
        return { app: await snapshot(fs), warning }
      })
    },
    'project.uploadPreview': async (input, fs) => {
      uploadPlan = null
      if (account.phase !== 'authenticated') throw new SyncError('upload_login', '请先登录所选站点。')
      return runOperation('preview', 'scanning', async ({ update }) => {
        if (typeof input?.localDir !== 'string' || !fs.isAbsolute(input.localDir) || input.localDir.length > 4096) {
          throw new SyncError('upload_input', '请选择要新建项目的本地目录。')
        }
        const root = fs.resolve(input.localDir)
        const requestedName = typeof input?.name === 'string' ? input.name.trim() : ''
        if (requestedName && projects.some(item => item.name.trim().toLowerCase() === requestedName.toLowerCase())) {
          throw new SyncError('upload_input', '远端已存在同名项目，目标项目不是空文件夹。')
        }
        const plan = await planUpload(root, { allowEmpty: true, fs })
        if (plan.starter) await assertDirEmpty(fs, root, 'upload_input')
        const token = randomUUID()
        uploadPlan = { ...plan, token, hostKey: fs.hostKey }
        update({ phase: 'scanning', percent: 100, completed: 1, total: 1, determinate: true })
        return {
          token, root: plan.root, name: requestedName || fs.basename(plan.root),
          files: plan.starter ? ['main.tex'] : plan.files.map(file => file.name),
          bytes: plan.bytes, starter: plan.starter
        }
      })
    },
    'project.upload': async (input, fs) => {
      if (account.phase !== 'authenticated') throw new SyncError('upload_login', '请先登录所选站点。')
      const plan = uploadPlan
      if (!plan || plan.token !== input?.token || plan.hostKey !== fs.hostKey) throw new SyncError('upload_input', '请重新预览要新建的项目目录。')
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!name || name.length > 100 || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) {
        throw new SyncError('upload_input', '项目名称须为 1 到 100 个字符，且不能包含文件名保留字符。')
      }
      if (plan.starter) await assertDirEmpty(fs, plan.root, 'upload_input')
      if (projects.some(item => item.name.trim().toLowerCase() === name.toLowerCase())) {
        throw new SyncError('upload_input', '远端已存在同名项目，目标项目不是空文件夹。')
      }
      uploadPlan = null
      return runOperation('create', 'packaging', async ({ update, range }) => {
        const zip = await buildProjectZip(plan, {
              fs,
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
        let nameWarning
        try {
          project = await upload(current.context, name, zip, site, {
            onProgress: event => {
              if (event.phase === 'authenticating') update({ phase: 'uploading', percent: 34 })
              else if (event.phase === 'uploading') update({ phase: 'uploading', percent: 45 })
              else if (event.phase === 'uploaded') update({ phase: 'uploading', percent: 72 })
            }
          })
          const findImported = async () => (await projectsFrom(current.context, site)).find(item => item.id === project.id)
          try {
            const imported = await findImported()
            if (!imported) throw new Error('Imported project is missing from the site project list')
            project = imported
            if (project.name !== name) {
              await renameRemote(current.context, project.url, name)
              project = await findImported() ?? project
            }
            if (project.name !== name) throw new Error('Requested name was not confirmed by the site')
          } catch {
            nameWarning = '项目已创建，但未能确认远端项目名与输入一致。请在站点核对项目名。'
          }
        } finally { await current.close().catch(() => {}) }
        projects = [...projects.filter(p => p.id !== project.id), project].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
        account = { ...account, message: `已登录 · ${projects.length} 个项目` }
        let warning
        try {
          await setHostBinding(fs, { enabled: false })
          await stopHost(fs.hostKey)
          if (plan.starter) {
            update({ phase: 'pulling', percent: 75 })
            const connection = await open(await sessionPath())
            let remote
            try {
              remote = new Remote(connection.context, project.url)
              await pull(remote, plan.root, { skipExisting: true, onProgress: range(75, 84, 'pulling'), fs })
            } finally { await remote?.close(); await connection.close() }
          }
          await setHostBinding(fs, { projectUrl: project.url, localDir: plan.root })
          update({ phase: 'starting_sync', percent: 85, detail: null })
          const expectedDocs = plan.starter ? ['main.tex'] : plan.files.map(file => file.name).filter(name => SYNC_DOC_RE.test(name))
          await start(fs, expectedDocs, range(85, 98, 'starting_sync'))
          await setHostBinding(fs, { enabled: true })
        } catch (error) {
          await stopHost(fs.hostKey)
          warning = error.code === 'import_documents'
            ? '项目已创建，但导入后的 TeX 路径与本地不一致，同步未启动。请核对远端文件结构。'
            : '项目已创建，但自动同步未启动。请检查网络和目录权限后，对已创建的项目手动绑定。'
        }
        const binding = await getHostBinding(fs)
        if (binding.projectUrl === project.url && binding.localDir === plan.root) await saveBinding(project, plan.root, undefined, fs.hostKey)
        update({ phase: 'starting_sync', percent: 100, detail: null })
        return { app: await snapshot(fs), project, warning: [nameWarning, warning].filter(Boolean).join(' ') || null }
      })
    },
    'sync.forcePreview': async (input, fs, workspace) => {
      forcePreview = null
      const binding = await getHostBinding(fs)
      if (!['push', 'pull'].includes(input?.direction) || !binding.localDir || !binding.projectUrl ||
          binding.projectUrl !== input.projectUrl || new URL(binding.projectUrl).origin !== site) {
        throw new SyncError('force_input', '请先选中并绑定要强制同步的项目。')
      }
      return runOperation('force_preview', 'scanning', async ({ range }) => {
        const connection = await open(await sessionPath())
        const remote = new Remote(connection.context, binding.projectUrl)
        try {
          await remote.connect({ allowEmpty: true, allDocuments: true })
          const plan = await planForceSync(fs, binding.localDir, remote, input.direction, range(10, 98, 'scanning'))
          const token = randomUUID()
          forcePreview = { token, host: fs.hostKey, workspace: workspace?.id, binding, site, direction: input.direction, fingerprint: plan.fingerprint }
          return { token, operations: plan.operations }
        } finally { await remote.close().finally(() => connection.close()) }
      })
    },
    'sync.forceApply': async (input, fs, workspace) => {
      const preview = forcePreview
      const binding = await getHostBinding(fs)
      if (!preview || input?.token !== preview.token || preview.host !== fs.hostKey || preview.workspace !== workspace?.id ||
          preview.site !== site || JSON.stringify(preview.binding) !== JSON.stringify(binding)) {
        throw new SyncError('force_input', '项目绑定已变化，请重新预览。')
      }
      forcePreview = null
      return runOperation('force', 'scanning', async ({ update, range }) => {
        const connection = await open(await sessionPath())
        const remote = new Remote(connection.context, binding.projectUrl)
        let recovery
        let applied = 0
        try {
          await remote.connect({ allowEmpty: true, allDocuments: true })
          await stopHost(fs.hostKey)
          const plan = await planForceSync(fs, binding.localDir, remote, preview.direction, range(8, 35, 'scanning'))
          if (plan.fingerprint !== preview.fingerprint) throw new SyncError('force_changed', '预览后文件发生变化，请重新预览。')
          await setHostBinding(fs, { enabled: false })
          recovery = await applyForceSync(fs, binding.localDir, remote, preview.direction, plan, (completed, total, detail) => {
            applied = completed + 1
            update({ phase: preview.direction === 'pull' ? 'pulling' : 'uploading', completed, total, percent: 35 + Math.round(completed / total * 45), detail })
          })
          update({ phase: 'verifying', percent: 80, completed: 0, total: 0, detail: null })
          await remote.refreshForceTree()
          const verified = await planForceSync(fs, binding.localDir, remote, preview.direction, range(80, 94, 'verifying'))
          if (verified.operations.length) throw new SyncError('force_changed', '执行后两端仍有差异，请重新预览。')
          await savePrivate(bindingStateFile(binding.projectUrl, binding.localDir, fs.hostKey), { root: fs.resolve(binding.localDir), baseline: {} })
        } catch (error) {
          if (!applied && binding.enabled) await start(fs).catch(() => {})
          if (applied) throw new SyncError('force_failed', `强制同步在第 ${applied} 项中断。先前的改动可能已生效，自动同步已暂停。请核对后重新预览。`)
          throw error
        } finally { await remote.close().finally(() => connection.close()) }
        let resumed = !binding.enabled
        if (binding.enabled) {
          try {
            update({ phase: 'starting_sync', percent: 95, completed: 0, total: 0, detail: null })
            await start(fs, undefined, range(95, 99, 'starting_sync'))
            await setHostBinding(fs, { enabled: true })
            resumed = true
          } catch { await stopHost(fs.hostKey) }
        }
        return { app: await snapshot(fs), recovery, resumed }
      })
    },
    'sync.start': async (_input, fs) => runOperation('sync_start', 'starting_sync', async ({ update, range }) => {
      await start(fs, undefined, range(10, 96, 'starting_sync'))
      await setHostBinding(fs, { enabled: true })
      update({ phase: 'starting_sync', percent: 100, detail: null })
      return snapshot(fs)
    }),
    'sync.stop': async (_input, fs) => { await setHostBinding(fs, { enabled: false }); await stopHost(fs.hostKey); return snapshot(fs) },
    'sync.resolveDeletion': async (input, fs) => {
      const runner = runners.get(fs.hostKey)
      if (!runner?.engine || typeof input?.id !== 'string' || !['keep', 'remove'].includes(input.decision)) {
        throw new SyncError('delete_decision', 'This deletion request is no longer current.')
      }
      let result
      const binding = await getHostBinding(fs)
      try { result = await runner.engine.resolveDeletion(input.id, input.decision === 'remove', input.files) }
      catch (error) { throw new SyncError('delete_decision', error.message) }
      if (result.root) {
        await setHostBinding(fs, { enabled: false })
        await stopHost(fs.hostKey)
        if (result.removed) {
          await forgetBinding(binding.projectUrl, binding.localDir, fs.hostKey).catch(() => {})
          await setHostBinding(fs, { projectUrl: '', localDir: '' })
          projects = projects.filter(project => project.url !== binding.projectUrl)
        }
      }
      return { app: await snapshot(fs), ...result }
    },
    'project.files': async (_input, fs) => {
      const binding = await getHostBinding(fs)
      if (!binding.localDir || !fs.isAbsolute(binding.localDir)) return { root: '', entries: [], truncated: false }
      const root = fs.resolve(binding.localDir)
      const info = await fs.stat(root).catch(() => null)
      if (!info?.isDirectory) return { root, entries: [], truncated: false }
      return fs.listTree(root)
    },
    'project.openFile': async (input, fs, workspace) => {
      const binding = await getHostBinding(fs)
      if (!binding.localDir || !fs.isAbsolute(binding.localDir)) throw new SyncError('file_input', '尚未绑定目录。')
      const rel = typeof input?.path === 'string' ? input.path : ''
      const root = fs.resolve(binding.localDir)
      const fullPath = fs.resolveFile(root, rel)
      const info = await fs.lstat(fullPath).catch(() => null)
      if (!info?.isFile || info.isSymbolicLink) throw new SyncError('file_input', '文件不存在或无法打开。')
      await openInOrcaEditor(orca, fullPath, root, workspace, fs.isRemote)
      return { opened: 'host', path: rel, fullPath }
    },
    'project.saveFile': async (input, fs) => {
      const binding = await getHostBinding(fs)
      if (!binding.localDir || !fs.isAbsolute(binding.localDir)) throw new SyncError('file_input', '尚未绑定目录。')
      const rel = typeof input?.path === 'string' ? input.path : ''
      if (typeof input?.content !== 'string') throw new SyncError('file_input', '文件内容无效。')
      const root = fs.resolve(binding.localDir)
      const fullPath = fs.resolveFile(root, rel)
      const info = await fs.lstat(fullPath).catch(() => null)
      if (!info?.isFile || info.isSymbolicLink) throw new SyncError('file_input', '文件不存在或无法保存。')
      await fs.writeText(root, rel, input.content, { exclusive: false })
      return { saved: true, path: rel }
    },
    'project.deleteLocal': async (input, fs) => {
      const binding = await getHostBinding(fs)
      const project = projects.find(item => item.url === binding.projectUrl)
      if (account.phase !== 'authenticated' || !project || !binding.localDir || !fs.isAbsolute(binding.localDir)) {
        throw new SyncError('delete_input', '尚未绑定可删除的项目目录。')
      }
      if ((input?.projectUrl && input.projectUrl !== project.url) || (input?.localDir && input.localDir !== binding.localDir)) {
        throw new SyncError('delete_input', '绑定已变化，请刷新后重试。')
      }
      const root = fs.resolve(binding.localDir)
      if (root === fs.dirname(root)) throw new SyncError('delete_input', '不能删除磁盘或系统根目录。')
      const info = await fs.lstat(root).catch(() => null)
      if (!info?.isDirectory || info.isSymbolicLink) throw new SyncError('delete_input', '绑定目录不存在或不是普通文件夹。')
      const worktreeLink = await fs.lstat(fs.join(root, '.git')).catch(() => null)
      if (worktreeLink?.isFile) throw new SyncError('delete_input', '请先在 Git 或 Orca 中移除该 worktree，再删除目录。')
      await setHostBinding(fs, { enabled: false })
      await stopHost(fs.hostKey)
      const recoveryPath = await fs.quarantine(root)
      const id = randomUUID()
      manualDeletion = { id, hostKey: fs.hostKey, projectUrl: project.url, projectName: project.name, localDir: root, recoveryPath }
      return {
        app: await snapshot(fs),
        recoveryPath,
        deletion: { id, manual: true, side: 'local', relative: '', projectName: project.name, localDir: root, recoveryPath }
      }
    },
    'project.resolveManualDeletion': async (input, fs) => {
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
      await forgetBinding(pending.projectUrl, pending.localDir, pending.hostKey).catch(() => {})
      await setHostBinding(fs, { projectUrl: '', localDir: '', enabled: false })
      return { app: await snapshot(fs), removed, recoveryPath: pending.recoveryPath }
    },
    'sync.status': (_input, fs) => snapshot(fs),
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
          label: workspace.target.label ?? ''
        }
      : null,
    routing: workspace.routing || { mode: 'auto', selectedServer: '', servers: [] }
  })
  for (const [name, fn] of Object.entries(actions)) orca.panels.handle(name, async request => {
    let input = request
    let workspace
    let fs = localFs
    if (workspaceRouter) {
      try { workspace = await workspaceRouter.resolve() }
      catch (error) { return { ok: false, error: error.message } }
      if (name !== 'app.status' && !hostManagementMethods.has(name) && request?.workspaceId !== workspace.id) {
        return { ok: false, error: '工作区已切换，请等待面板加载后重试。' }
      }
      input = request?.input ?? undefined
      if (hostManagementMethods.has(name)) {
        try {
          if (name === 'host.list') return { ok: true, value: { ...(await workspaceRouter.listConfig()), activeHostId: workspace.hostId } }
          if (name === 'host.select') return { ok: true, value: await workspaceRouter.selectMode(input) }
          if (name === 'host.configure') return { ok: true, value: await workspaceRouter.configureHost(workspace.hostId, input) }
          if (name === 'host.test') return { ok: true, value: await workspaceRouter.testTarget(input) }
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
              site, customSites: [...customSites],
              account: { phase: 'unconfigured', message: '当前远程主机尚未配置 SSH 连接。' },
              projects: [],
              binding: { localDir: '', projectUrl: '' },
              sync: { running: false, files: {}, progress: null },
              operation: null,
              workspace: workspaceMeta(workspace)
            }
          }
        }
        return { ok: false, error: '当前远程主机尚未配置 SSH 连接。' }
      }
      fs = fsForWorkspace(workspace)
    }
    const run = async () => {
      try {
        const value = await fn(input, fs, workspace)
        if (workspace && name === 'app.status') {
          return { ok: true, value: { ...value, workspace: workspaceMeta(workspace) } }
        }
        return { ok: true, value }
      } catch (error) {
        const safeMessages = ['请填写目录的绝对路径。', '请填写本地目录的绝对路径。', '请先登录并选择项目。', '请先登录再浏览目录。', '无法读取此目录，请检查访问权限或选择其他目录。', '无法读取此远程目录，请检查访问权限或选择其他目录。', '请输入有效的文件夹名称。', '同名文件或文件夹已存在。', '无法新建文件夹，请检查目录权限。', '登录窗口已关闭。', '登录窗口已关闭，请重新登录。', '认证状态已过期，请关闭登录窗口后重试。']
        const explicitError = error instanceof SyncError && /^(upload_|rename_|delete_|history_|file_|pull_|site_)/.test(error.code)
        return { ok: false, error: safeMessages.includes(error.message) || explicitError ? error.message : '操作未完成，请检查网络、登录状态或目录权限后重试。' }
      }
    }
    return ['auth.input', 'app.status'].includes(name) ? run() : serial(run)
  })
  const subscription = orca.settings.onDidChange(() => {
    if (internal) return
    clearTimeout(settingsTimer)
    settingsTimer = setTimeout(() => { void serial(async () => { if ((await config()).enabled) await start(localFs); else await stopHost('local') }).catch(() => {}) }, 200)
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
      await refresh(localFs)
      if (settings.enabled) await start(localFs).catch(() => {})
    }),
    dispose: async () => { clearTimeout(settingsTimer); subscription?.dispose(); workspaceRouter?.close(); await tail; await flow?.close(); await stopAll() }
  }
}

export default function activate(orca) {
  const controller = createController(orca, { workspaceRouter: createWorkspaceRouter(orca) })
  dispose = controller.dispose
  void controller.bootstrap().catch(error => console.warn('初始化同步服务失败：', error.code || error.name))
}
export async function deactivate() { await dispose?.().catch(() => {}) }
