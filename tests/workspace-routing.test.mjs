import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createController } from '../src/worker.mjs'
import { createWorkspaceRouter, listSshConfigHosts, loadRemoteHosts, matchWorkspace, validateHostTarget } from '../src/workspace-routing.mjs'
import { parseBridgePort, readBridgeToken, resolveTokenFile } from '../src/ssh-bridge.mjs'

test('ssh-bridge validates non-privileged ports and resolves token path with env and state fallbacks', async () => {
  assert.equal(parseBridgePort('8765'), 8765)
  assert.equal(parseBridgePort('19000'), 19000)
  for (const bad of ['0', '80', '1023', '65536', 'abc', '8765.5']) {
    assert.throws(() => parseBridgePort(bad))
  }

  const dir = await mkdtemp(path.join(tmpdir(), 'latex-bridge-test-'))
  try {
    const token = 'a'.repeat(64)
    const explicit = path.join(dir, 'custom-token')
    await writeFile(explicit, JSON.stringify(token))
    assert.equal(await resolveTokenFile({ LATEX_SYNC_TOKEN_FILE: explicit }), explicit)
    assert.equal(await readBridgeToken({ LATEX_SYNC_TOKEN_FILE: explicit }), token)

    const xdg = path.join(dir, 'state')
    const stateTokenFile = path.join(xdg, 'cstcloud-latex-sync', 'web-token')
    await mkdir(path.dirname(stateTokenFile), { recursive: true })
    await writeFile(stateTokenFile, JSON.stringify(token))
    assert.equal(await resolveTokenFile({ XDG_STATE_HOME: xdg }), stateTokenFile)
    assert.equal(await readBridgeToken({ XDG_STATE_HOME: xdg }), token)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('matchWorkspace resolves paired workspaces dynamically via project.list without hardcoded UUIDs', () => {
  const context = { workspaceId: 'repo-uuid-1::/mnt/data/paper', displayName: 'paper' }
  const projects = [{ id: 'repo-uuid-1', name: 'paper', hostId: 'runtime:remote-1' }]
  const matched = matchWorkspace(context, [], projects)
  assert.deepEqual(matched, { name: 'paper', path: '/mnt/data/paper', hostId: 'runtime:remote-1' })
})

test('validateHostTarget rejects SSH option injection and invalid ports', () => {
  assert.deepEqual(validateHostTarget({ sshHost: 'gpu-box', sshPort: 2222, port: 18080, label: 'Lab GPU' }), { sshHost: 'gpu-box', sshPort: 2222, port: 18080, label: 'Lab GPU' })
  assert.throws(() => validateHostTarget({ sshHost: '-oProxyCommand=calc', port: 8765 }))
  assert.throws(() => validateHostTarget({ sshHost: 'bad host', port: 8765 }))
  assert.throws(() => validateHostTarget({ sshHost: 'gpu-box', port: 22 }))
  assert.throws(() => validateHostTarget({ sshHost: 'gpu-box', sshPort: 70000, port: 8765 }))
})

test('listSshConfigHosts parses concrete Host aliases and skips wildcards', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'latex-ssh-cfg-'))
  try {
    const file = path.join(dir, 'config')
    await writeFile(file, [
      '# comment',
      'Host *',
      '  ServerAliveInterval 30',
      'Host lab-gpu build-* !ignored box2',
      '  HostName 10.0.0.2',
      'Host lab-gpu',
      '  User alice'
    ].join('\n'))
    assert.deepEqual(await listSshConfigHosts(file), ['box2', 'lab-gpu'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('workspace router surfaces unconfigured remote host and routes immediately after host.configure', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'latex-routing-test-'))
  const configFile = path.join(dir, 'remote-hosts.json')
  try {
    const handlers = new Map()
    const settings = { enabled: false }
    const forwarded = []
    const orca = {
      host: {
        has: method => ['workspace.list', 'project.list'].includes(method),
        call: async method => {
          if (method === 'workspace.readContext') return { workspaceId: 'repo-42::/srv/paper', displayName: 'paper' }
          if (method === 'workspace.list') return { workspaces: [] }
          if (method === 'project.list') return { projects: [{ id: 'repo-42', name: 'paper', hostId: 'runtime:node-42' }] }
          throw Error('unexpected host call: ' + method)
        }
      },
      panels: { handle: (name, fn) => handlers.set(name, fn) },
      settings: {
        get: async name => name ? settings[name] : { ...settings },
        set: async (name, value) => { settings[name] = value },
        onDidChange: () => ({ dispose() {} })
      }
    }
    const router = createWorkspaceRouter(orca, {
      configFile,
      open: target => ({
        ended: false,
        close() {},
        async request(method, input) {
          forwarded.push({ target, method, input })
          return {
            ok: true,
            value: {
              site: 'https://latex.cstcloud.cn',
              account: { phase: 'signed_out', message: '请先登录。' },
              projects: [],
              binding: { localDir: '', projectUrl: '' },
              sync: { running: false, files: {}, progress: null },
              operation: null
            }
          }
        }
      })
    })
    const controller = createController(orca, {
      workspaceRouter: router,
      open: async () => { throw Object.assign(Error(), { code: 'ENOENT' }) }
    })
    try {
      const initial = await handlers.get('app.status')({})
      assert.equal(initial.ok, true)
      assert.equal(initial.value.account.phase, 'unconfigured')
      assert.equal(initial.value.workspace.hostId, 'runtime:node-42')
      assert.equal(initial.value.workspace.unconfigured, true)

      const blocked = await handlers.get('projects.refresh')({ workspaceId: 'repo-42::/srv/paper', input: null })
      assert.equal(blocked.ok, false)

      const configured = await handlers.get('host.configure')({
        workspaceId: 'repo-42::/srv/paper',
        input: { label: 'Lab Server', sshHost: 'remote-box', sshPort: 2222, port: 19876 }
      })
      assert.equal(configured.ok, true)
      const stored = await loadRemoteHosts(configFile)
      assert.deepEqual(stored.hosts['runtime:node-42'], { label: 'Lab Server', sshHost: 'remote-box', sshPort: 2222, port: 19876 })

      const probe = await handlers.get('host.test')({
        workspaceId: 'repo-42::/srv/paper',
        input: { sshHost: 'remote-box', sshPort: 2222, port: 19876 }
      })
      assert.equal(probe.ok, true)
      assert.equal(probe.value.reachable, true)

      const switchedLocal = await handlers.get('host.select')({
        workspaceId: 'repo-42::/srv/paper',
        input: { mode: 'local' }
      })
      assert.equal(switchedLocal.ok, true)
      const localView = await handlers.get('app.status')({})
      assert.equal(localView.ok, true)
      assert.equal(localView.value.workspace.host, '本机')
      assert.equal(localView.value.workspace.routing.mode, 'local')

      await handlers.get('host.select')({ workspaceId: 'repo-42::/srv/paper', input: { mode: 'auto' } })
      const after = await handlers.get('app.status')({})
      assert.equal(after.ok, true)
      assert.equal(after.value.account.phase, 'signed_out')
      assert.equal(after.value.workspace.unconfigured, false)
      assert.equal(after.value.workspace.host, 'Lab Server')
      assert.equal(forwarded.at(-1).target.sshHost, 'remote-box')
      assert.equal(forwarded.at(-1).target.sshPort, 2222)
      assert.equal(forwarded.at(-1).target.port, 19876)
    } finally { await controller.dispose() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})
