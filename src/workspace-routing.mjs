import path from 'node:path'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { savePrivate, stateDir } from './session.mjs'
import { createSshFs } from './fs-adapter.mjs'

export function remoteHostsFile(env = process.env) {
  return env.LATEX_SYNC_REMOTE_HOSTS_FILE || path.join(stateDir(), 'remote-hosts.json')
}

export function serverKey(target) {
  return target.sshPort ? `${target.sshHost}:${target.sshPort}` : target.sshHost
}

export function validateHostTarget(input) {
  const sshHost = typeof input?.sshHost === 'string' ? input.sshHost.trim() : typeof input?.name === 'string' ? input.name.trim() : ''
  if (!sshHost || sshHost.length > 128 || sshHost.startsWith('-') || !/^[A-Za-z0-9._@:-]+$/.test(sshHost)) {
    throw Error('请输入有效的 SSH 主机别名或 user@host（不能以 - 开头，不能包含空格）。')
  }
  let sshPort
  if (input?.sshPort !== undefined && input?.sshPort !== null && String(input.sshPort).trim() !== '') {
    sshPort = Number(input.sshPort)
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
      throw Error('SSH 端口必须为 1 到 65535 之间的整数。')
    }
  }
  const label = typeof input?.label === 'string' ? input.label.trim().slice(0, 60) : ''
  return {
    sshHost,
    ...(sshPort ? { sshPort } : {}),
    ...(label ? { label } : {})
  }
}

export async function listSshConfigHosts(sshConfigPath = path.join(homedir(), '.ssh', 'config')) {
  let text
  try { text = await readFile(sshConfigPath, 'utf8') }
  catch { return [] }
  const found = new Set()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    const match = /^Host\s+(.+)$/i.exec(line)
    if (!match) continue
    for (const token of match[1].split(/\s+/)) {
      if (!token || /[*?!]/.test(token) || token.startsWith('-') || token.length > 128) continue
      if (/^[A-Za-z0-9._@:-]+$/.test(token)) found.add(token)
    }
  }
  return [...found].sort((a, b) => a.localeCompare(b))
}

function emptyConfig() {
  return {
    mode: 'auto',
    selectedServer: '',
    servers: {},
    hosts: {},
    pairedRepositories: {}
  }
}

export async function loadRemoteHosts(file = remoteHostsFile()) {
  const empty = emptyConfig()
  let raw
  try { raw = JSON.parse(await readFile(file, 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return empty
    throw error
  }
  const mode = ['auto', 'local', 'remote'].includes(raw?.mode) ? raw.mode : 'auto'
  const selectedServer = typeof raw?.selectedServer === 'string' ? raw.selectedServer : ''
  const servers = {}
  if (raw?.servers && typeof raw.servers === 'object' && !Array.isArray(raw.servers)) {
    for (const [id, entry] of Object.entries(raw.servers)) {
      if (typeof id !== 'string' || !id) continue
      try { servers[id] = validateHostTarget(entry) } catch { /* Skip malformed server entry. */ }
    }
  }
  const hosts = {}
  if (raw?.hosts && typeof raw.hosts === 'object' && !Array.isArray(raw.hosts)) {
    for (const [hostId, entry] of Object.entries(raw.hosts)) {
      if (typeof hostId !== 'string' || !hostId) continue
      try { hosts[hostId] = validateHostTarget(entry) } catch { /* Skip malformed host entry. */ }
    }
  }
  const pairedRepositories = {}
  if (raw?.pairedRepositories && typeof raw.pairedRepositories === 'object' && !Array.isArray(raw.pairedRepositories)) {
    for (const [repoId, hostId] of Object.entries(raw.pairedRepositories)) {
      if (typeof repoId === 'string' && repoId && typeof hostId === 'string' && hostId) {
        pairedRepositories[repoId] = hostId
      }
    }
  }
  return { mode, selectedServer, servers, hosts, pairedRepositories }
}

export function listConfiguredServers(config) {
  const byId = new Map()
  const seenKeys = new Set()
  for (const [id, entry] of Object.entries(config.servers || {})) {
    byId.set(id, { id, ...entry })
    seenKeys.add(serverKey(entry))
  }
  for (const entry of Object.values(config.hosts || {})) {
    const key = serverKey(entry)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    byId.set(key, { id: key, ...entry })
  }
  return [...byId.values()]
}

export function matchWorkspace(context, workspaces = [], projects = [], pairedRepositories = {}) {
  const id = context?.workspaceId
  if (!id) return null
  const exact = workspaces.find(row => row.id === id)
  if (exact) return exact
  const splitAt = id.indexOf('::')
  const workspacePath = splitAt >= 0 ? id.slice(splitAt + 2).replaceAll('\\', '/') : null
  if (!workspacePath) return null
  const projectId = id.slice(0, splitAt)
  const projectMatch = projects.find(row => row.id === projectId && row.hostId)
  if (projectMatch && workspacePath.startsWith('/')) {
    return { name: context.displayName || projectMatch.name, path: workspacePath, hostId: projectMatch.hostId }
  }
  const pairedHost = pairedRepositories?.[projectId]
  if (pairedHost && workspacePath.startsWith('/')) {
    return { name: context.displayName, path: workspacePath, hostId: pairedHost }
  }
  const matches = workspaces.filter(row => row.path?.replaceAll('\\', '/') === workspacePath)
  return matches.length === 1 ? matches[0] : null
}

export function createWorkspaceRouter(orca, options = {}) {
  const configFile = options.configFile || remoteHostsFile()
  const sshConfigFile = options.sshConfigFile
  const fsFactory = options.createSshFs || createSshFs
  let cachedId, cachedRow
  const resetCache = () => { cachedId = undefined; cachedRow = undefined }
  return {
    async resolve() {
      const context = await orca.host.call('workspace.readContext')
      if (!context?.workspaceId) throw Error('请先在 Orca 中选中工作区。')
      const config = await loadRemoteHosts(configFile).catch(emptyConfig)
      if (cachedId !== context.workspaceId || !cachedRow) {
        const workspaces = (!orca.host?.has || orca.host.has('workspace.list'))
          ? ((await orca.host.call('workspace.list', {}))?.workspaces || [])
          : []
        let row = matchWorkspace(context, workspaces, [], config.pairedRepositories)
        if (!row && orca.host?.has && orca.host.has('project.list')) {
          const projects = (await orca.host.call('project.list', {}).catch(() => null))?.projects || []
          row = matchWorkspace(context, workspaces, projects, config.pairedRepositories)
        }
        cachedRow = row
        cachedId = context.workspaceId
      }
      if (!cachedRow) throw Error('无法识别当前工作区的主机。')
      const detectedHostId = cachedRow.hostId || 'local'
      const servers = listConfiguredServers(config)
      const routing = { mode: config.mode, selectedServer: config.selectedServer || '', servers }

      if (config.mode === 'local') {
        return {
          id: context.workspaceId,
          name: cachedRow.name,
          path: cachedRow.path,
          hostId: detectedHostId,
          host: '本机',
          target: null,
          unconfigured: false,
          routing
        }
      }

      if (config.mode === 'remote') {
        const selected = servers.find(item => item.id === config.selectedServer)
        const target = selected ? { hostId: selected.id, ...validateHostTarget(selected) } : null
        return {
          id: context.workspaceId,
          name: cachedRow.name,
          path: cachedRow.path,
          hostId: detectedHostId,
          host: target ? (target.label || target.sshHost) : '远程服务器',
          target,
          unconfigured: !target,
          routing
        }
      }

      if (detectedHostId === 'local') {
        return {
          id: context.workspaceId,
          name: cachedRow.name,
          path: cachedRow.path,
          hostId: detectedHostId,
          host: '本机',
          target: null,
          unconfigured: false,
          routing
        }
      }
      const entry = config.hosts[detectedHostId]
      const target = entry ? { hostId: detectedHostId, ...entry } : null
      return {
        id: context.workspaceId,
        name: cachedRow.name,
        path: cachedRow.path,
        hostId: detectedHostId,
        host: target ? (target.label || target.sshHost) : detectedHostId,
        target,
        unconfigured: !target,
        routing
      }
    },
    async listConfig() {
      const config = await loadRemoteHosts(configFile).catch(emptyConfig)
      return {
        mode: config.mode,
        selectedServer: config.selectedServer || '',
        servers: listConfiguredServers(config),
        sshPresets: await listSshConfigHosts(sshConfigFile)
      }
    },
    async selectMode(input) {
      const mode = input?.mode
      if (!['auto', 'local', 'remote'].includes(mode)) throw Error('无效的连接模式。')
      const config = await loadRemoteHosts(configFile).catch(emptyConfig)
      const servers = listConfiguredServers(config)
      if (mode === 'remote') {
        const serverId = typeof input?.serverId === 'string' ? input.serverId : ''
        if (!servers.some(item => item.id === serverId)) throw Error('请选择已保存的远程服务器。')
        config.selectedServer = serverId
      } else {
        config.selectedServer = ''
      }
      config.mode = mode
      await savePrivate(configFile, config)
      resetCache()
      return { mode: config.mode, selectedServer: config.selectedServer, servers }
    },
    async configureHost(hostId, input) {
      const target = validateHostTarget(input)
      const config = await loadRemoteHosts(configFile).catch(emptyConfig)
      const id = (typeof input?.id === 'string' && input.id.trim()) || serverKey(target)
      config.servers[id] = target
      const bindHostId = typeof input?.bindHostId === 'string' ? input.bindHostId : hostId
      if (bindHostId && bindHostId !== 'local' && input?.bindWorkspace !== false) {
        config.hosts[bindHostId] = target
      }
      if (input?.switchTo === true) {
        config.mode = 'remote'
        config.selectedServer = id
      }
      await savePrivate(configFile, config)
      resetCache()
      return { id, target, mode: config.mode, selectedServer: config.selectedServer, servers: listConfiguredServers(config) }
    },
    async removeHost(hostId, serverId) {
      const config = await loadRemoteHosts(configFile).catch(emptyConfig)
      let changed = false
      if (serverId && Object.hasOwn(config.servers, serverId)) {
        delete config.servers[serverId]
        if (config.selectedServer === serverId) {
          config.selectedServer = ''
          if (config.mode === 'remote') config.mode = 'auto'
        }
        changed = true
      }
      if (hostId && Object.hasOwn(config.hosts, hostId)) {
        delete config.hosts[hostId]
        changed = true
      }
      if (changed) {
        await savePrivate(configFile, config)
        resetCache()
      }
      return { removed: changed, mode: config.mode, selectedServer: config.selectedServer, servers: listConfiguredServers(config) }
    },
    async testTarget(input) {
      const validated = validateHostTarget(input)
      return fsFactory(validated).testConnection()
    },
    createFs(target) {
      return fsFactory(target)
    },
    close() {}
  }
}
