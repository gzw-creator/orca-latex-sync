import path from 'node:path'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { savePrivate, stateDir } from './session.mjs'

export const DEFAULT_BRIDGE_NODE = '/usr/bin/node'
export const DEFAULT_BRIDGE_SCRIPT = '/opt/cstcloud-latex-sync/src/ssh-bridge.mjs'
export const DEFAULT_REMOTE_PORT = 8765

export function remoteHostsFile(env = process.env) {
  return env.LATEX_SYNC_REMOTE_HOSTS_FILE || path.join(stateDir(), 'remote-hosts.json')
}

function validCommandPath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\r\n]/.test(value)
}

export function serverKey(target) {
  const sshPart = target.sshPort ? `${target.sshHost}:${target.sshPort}` : target.sshHost
  return `${sshPart}/${target.port}`
}

export function validateHostTarget(input) {
  const sshHost = typeof input?.sshHost === 'string' ? input.sshHost.trim() : typeof input?.name === 'string' ? input.name.trim() : ''
  if (!sshHost || sshHost.length > 128 || sshHost.startsWith('-') || !/^[A-Za-z0-9._@:-]+$/.test(sshHost)) {
    throw Error('请输入有效的 SSH 主机别名或 user@host（不能以 - 开头，不能包含空格）。')
  }
  const port = Number(input?.port ?? DEFAULT_REMOTE_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw Error('服务端口必须为 1024 到 65535 之间的整数。')
  }
  let sshPort
  if (input?.sshPort !== undefined && input?.sshPort !== null && String(input.sshPort).trim() !== '') {
    sshPort = Number(input.sshPort)
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
      throw Error('SSH 端口必须为 1 到 65535 之间的整数。')
    }
  }
  const label = typeof input?.label === 'string' ? input.label.trim().slice(0, 60) : ''
  const node = input?.node ? String(input.node).trim() : ''
  const bridge = input?.bridge ? String(input.bridge).trim() : ''
  if (node && !validCommandPath(node)) throw Error('远端 Node 路径无效。')
  if (bridge && !validCommandPath(bridge)) throw Error('远端桥接脚本路径无效。')
  return {
    sshHost,
    port,
    ...(sshPort ? { sshPort } : {}),
    ...(label ? { label } : {}),
    ...(node ? { node } : {}),
    ...(bridge ? { bridge } : {})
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
    defaults: { node: DEFAULT_BRIDGE_NODE, bridge: DEFAULT_BRIDGE_SCRIPT },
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
  const defaults = {
    node: validCommandPath(raw?.defaults?.node) ? raw.defaults.node : DEFAULT_BRIDGE_NODE,
    bridge: validCommandPath(raw?.defaults?.bridge) ? raw.defaults.bridge : DEFAULT_BRIDGE_SCRIPT
  }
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
  return { mode, selectedServer, servers, hosts, defaults, pairedRepositories }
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

export async function saveRemoteHost(hostId, input, file = remoteHostsFile()) {
  if (typeof hostId !== 'string' || !hostId || hostId === 'local' || hostId.length > 256) {
    throw Error('无效的远程主机标识。')
  }
  const target = validateHostTarget(input)
  const config = await loadRemoteHosts(file).catch(emptyConfig)
  config.hosts[hostId] = target
  const id = serverKey(target)
  if (!config.servers[id]) config.servers[id] = target
  await savePrivate(file, config)
  return target
}

export async function removeRemoteHost(hostId, file = remoteHostsFile()) {
  const config = await loadRemoteHosts(file).catch(() => null)
  if (!config || !Object.hasOwn(config.hosts, hostId)) return false
  delete config.hosts[hostId]
  await savePrivate(file, config)
  return true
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

function connect(target) {
  const node = target.node || DEFAULT_BRIDGE_NODE
  const bridge = target.bridge || DEFAULT_BRIDGE_SCRIPT
  const args = [
    '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2'
  ]
  if (target.sshPort) args.push('-p', String(target.sshPort))
  args.push('--', target.sshHost, node, bridge, String(target.port))
  const child = spawn('ssh', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const pending = new Map()
  let next = 0, ended = false
  const close = () => {
    if (ended) return
    ended = true
    child.kill()
    for (const resolve of pending.values()) resolve(null)
  }
  child.on('error', close)
  child.on('close', close)
  child.stdin.on('error', close)
  createInterface({ input: child.stdout }).on('line', line => {
    let reply
    try { reply = JSON.parse(line) } catch { return }
    pending.get(reply?.id)?.(reply.result)
  })
  return {
    get ended() { return ended },
    close,
    request(method, input) {
      return new Promise(resolve => {
        if (ended) return resolve(null)
        const id = ++next
        const timer = setTimeout(() => { pending.get(id)?.(null) }, method === 'app.status' ? 12000 : 85000)
        pending.set(id, result => {
          clearTimeout(timer)
          pending.delete(id)
          resolve(result)
        })
        child.stdin.write(JSON.stringify({ id, method, input }) + '\n')
      })
    }
  }
}

export function createWorkspaceRouter(orca, options = {}) {
  const open = typeof options === 'function' ? options : (options.open || connect)
  const configFile = typeof options === 'function' ? remoteHostsFile() : (options.configFile || remoteHostsFile())
  const sshConfigFile = typeof options === 'function' ? undefined : options.sshConfigFile
  const connections = new Map()
  let cachedId, cachedRow
  const resetCache = () => { cachedId = undefined; cachedRow = undefined }
  const closeAll = () => {
    for (const client of connections.values()) client.close()
    connections.clear()
  }
  const hydrateTarget = (entry, config, hostId) => ({
    hostId: hostId || serverKey(entry),
    sshHost: entry.sshHost,
    port: entry.port,
    ...(entry.sshPort ? { sshPort: entry.sshPort } : {}),
    ...(entry.label ? { label: entry.label } : {}),
    node: entry.node || config.defaults.node,
    bridge: entry.bridge || config.defaults.bridge
  })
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
        const target = selected ? hydrateTarget(selected, config, selected.id) : null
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
      const target = entry ? hydrateTarget(entry, config, detectedHostId) : null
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
        defaults: config.defaults,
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
      closeAll()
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
        closeAll()
        resetCache()
      }
      return { removed: changed, mode: config.mode, selectedServer: config.selectedServer, servers: listConfiguredServers(config) }
    },
    async testTarget(input) {
      const config = await loadRemoteHosts(configFile).catch(emptyConfig)
      const validated = validateHostTarget(input)
      const target = hydrateTarget(validated, config)
      const client = open(target)
      try {
        const result = await client.request('app.status', null)
        if (result?.ok) return { reachable: true, message: `已连接到 ${target.sshHost}:${target.port}` }
        return { reachable: false, message: `无法连接 ${target.sshHost}:${target.port} 的 latex-sync 服务，请检查 SSH 免密登录与远端服务状态。` }
      } finally {
        client.close()
      }
    },
    async request(target, method, input) {
      const key = target.hostId || serverKey(target)
      let client = connections.get(key)
      if (!client || client.ended) {
        client = open(target)
        connections.set(key, client)
      }
      const result = await client.request(method, input)
      return result ?? {
        ok: false,
        error: method === 'project.upload'
          ? `与 ${target.sshHost} 的连接中断。请刷新远端项目列表确认上传结果，再决定是否重试。`
          : `无法连接 ${target.sshHost} 的 latex-sync 服务，请检查 SSH 和远端服务。`
      }
    },
    close: closeAll
  }
}
