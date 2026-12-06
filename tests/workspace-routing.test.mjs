import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createController } from '../src/worker.mjs'
import { createSshFs, shQuote } from '../src/fs-adapter.mjs'
import { createWorkspaceRouter, listSshConfigHosts, loadRemoteHosts, matchWorkspace, validateHostTarget } from '../src/workspace-routing.mjs'

test('shQuote safely quotes single quotes and shell metacharacters', () => {
  assert.equal(shQuote("/mnt/data/it's a $test"), "'/mnt/data/it'\\''s a $test'")
})

test('createSshFs delegates filesystem operations over SSH without remote installation', async () => {
  const calls = []
  const exec = async (target, script, opts = {}) => {
    calls.push({ target, script, opts })
    if (script.includes('printf "OK\\n"')) {
      return { code: 0, stdout: Buffer.from('OK\n'), stderr: '' }
    }
    if (script.includes('ls -A')) {
      return { code: 0, stdout: Buffer.from('EMPTY\n'), stderr: '' }
    }
    if (script.includes('find . -mindepth 1')) {
      return { code: 0, stdout: Buffer.from('D\tsections\nF\t16\tmain.tex\nF\t24\tsections/intro.tex\n'), stderr: '' }
    }
    if (script.includes('cat -- "$cur"')) {
      return { code: 0, stdout: Buffer.from('\\section{Hello}\n'), stderr: '' }
    }
    if (script.includes('base64 -d')) {
      return { code: 0, stdout: Buffer.from(''), stderr: '' }
    }
    if (script.includes("stat -c '%s:%Y'")) {
      return { code: 0, stdout: Buffer.from('F\t16:1700000001\tmain.tex\n'), stderr: '' }
    }
    return { code: 0, stdout: Buffer.from('OK\n'), stderr: '' }
  }

  const fs = createSshFs({ sshHost: 'gpu-box', sshPort: 2222 }, { exec })
  assert.equal(fs.isRemote, true)
  assert.equal(fs.hostKey, 'gpu-box:2222')

  const conn = await fs.testConnection()
  assert.equal(conn.reachable, true)

  assert.equal(await fs.isDirEmpty('/srv/paper'), true)

  const tree = await fs.listTree('/srv/paper')
  assert.equal(tree.entries.length, 2)
  assert.equal(tree.entries[0].name, 'sections')
  assert.equal(tree.entries[0].kind, 'dir')
  assert.equal(tree.entries[0].children[0].path, 'sections/intro.tex')
  assert.equal(tree.entries[1].name, 'main.tex')

  const snap = await fs.readTextSnapshot('/srv/paper', 'main.tex')
  assert.equal(snap.text, '\\section{Hello}\n')

  await fs.writeText('/srv/paper', 'main.tex', '\\section{Updated}\n', { exclusive: false })
  assert.ok(calls.some(c => c.script.includes('base64 -d')))

  const scanned = await fs.scanDocs('/srv/paper', ['main.tex'])
  assert.equal(scanned.get('main.tex')?.sig, '16:1700000001')
})

test('matchWorkspace resolves paired workspaces dynamically via project.list without hardcoded UUIDs', () => {
  const context = { workspaceId: 'repo-uuid-1::/mnt/data/paper', displayName: 'paper' }
  const projects = [{ id: 'repo-uuid-1', name: 'paper', hostId: 'runtime:remote-1' }]
  const matched = matchWorkspace(context, [], projects)
  assert.deepEqual(matched, { name: 'paper', path: '/mnt/data/paper', hostId: 'runtime:remote-1' })
})

test('validateHostTarget rejects SSH option injection and invalid SSH ports', () => {
  assert.deepEqual(validateHostTarget({ sshHost: 'gpu-box', sshPort: 2222, label: 'Lab GPU' }), { sshHost: 'gpu-box', sshPort: 2222, label: 'Lab GPU' })
  assert.deepEqual(validateHostTarget({ sshHost: 'gpu-box', port: 8765 }), { sshHost: 'gpu-box' })
  assert.throws(() => validateHostTarget({ sshHost: '-oProxyCommand=calc' }))
  assert.throws(() => validateHostTarget({ sshHost: 'bad host' }))
  assert.throws(() => validateHostTarget({ sshHost: 'gpu-box', sshPort: 70000 }))
  assert.throws(() => validateHostTarget({ sshHost: 'gpu-box', sshPort: 0 }))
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

test('workspace router surfaces unconfigured remote host and connects directly over SSH after host.configure', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'latex-routing-test-'))
  const configFile = path.join(dir, 'remote-hosts.json')
  try {
    const handlers = new Map()
    const settings = { enabled: false }
    const sshCalls = []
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
      createSshFs: target => createSshFs(target, {
        exec: async (t, script) => {
          sshCalls.push({ target: t, script })
          return { code: 0, stdout: Buffer.from('OK\n'), stderr: '' }
        }
      })
    })
    const controller = createController(orca, {
      workspaceRouter: router,
      open: async () => { throw Object.assign(Error(), { code: 'ENOENT' }) }
    })
    try {
      await controller.bootstrap()
      const initial = await handlers.get('app.status')({})
      assert.equal(initial.ok, true)
      assert.equal(initial.value.account.phase, 'unconfigured')
      assert.equal(initial.value.workspace.hostId, 'runtime:node-42')
      assert.equal(initial.value.workspace.unconfigured, true)

      const blocked = await handlers.get('projects.refresh')({ workspaceId: 'repo-42::/srv/paper', input: null })
      assert.equal(blocked.ok, false)

      const configured = await handlers.get('host.configure')({
        workspaceId: 'repo-42::/srv/paper',
        input: { label: 'Lab Server', sshHost: 'remote-box', sshPort: 2222 }
      })
      assert.equal(configured.ok, true)
      const stored = await loadRemoteHosts(configFile)
      assert.deepEqual(stored.hosts['runtime:node-42'], { label: 'Lab Server', sshHost: 'remote-box', sshPort: 2222 })

      const probe = await handlers.get('host.test')({
        workspaceId: 'repo-42::/srv/paper',
        input: { sshHost: 'remote-box', sshPort: 2222 }
      })
      assert.equal(probe.ok, true)
      assert.equal(probe.value.reachable, true)
      assert.equal(sshCalls.at(-1).target.sshHost, 'remote-box')
      assert.equal(sshCalls.at(-1).target.sshPort, 2222)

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
      assert.equal(after.value.workspace.target.sshHost, 'remote-box')
      assert.equal(after.value.workspace.target.sshPort, 2222)
    } finally { await controller.dispose() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})
