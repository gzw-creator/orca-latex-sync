import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createController } from '../src/worker.mjs'
import { LoginFlow, safeLoginURL } from '../src/login-flow.mjs'
import { defaultSession, normalizeSiteOrigin, projectId, SITE } from '../src/session.mjs'

const testState = await mkdtemp(path.join(tmpdir(), 'latex-custom-site-'))
process.env.XDG_STATE_HOME = testState
after(() => rm(testState, { recursive: true, force: true }))

test('normalizeSiteOrigin and safeLoginURL validate custom Overleaf-compatible sites', () => {
  assert.equal(normalizeSiteOrigin('https://overleaf.example.edu.cn/project/'), 'https://overleaf.example.edu.cn')
  assert.equal(normalizeSiteOrigin('http://localhost:8080/login'), 'http://localhost:8080')
  assert.equal(normalizeSiteOrigin('http://127.0.0.1:9000'), 'http://127.0.0.1:9000')
  assert.throws(() => normalizeSiteOrigin('http://insecure.example.com'))
  assert.throws(() => normalizeSiteOrigin('https://user:pass@overleaf.example.edu.cn'))
  assert.throws(() => normalizeSiteOrigin('not-a-url'))

  const custom = 'https://overleaf.example.edu.cn'
  assert.equal(safeLoginURL('https://overleaf.example.edu.cn/login', custom), true)
  assert.equal(safeLoginURL('https://sso.example.edu.cn/cas/login', custom), true)
  assert.equal(safeLoginURL('http://sso.example.edu.cn/cas/login', custom), false)
  assert.equal(safeLoginURL('http://127.0.0.1:8080/login', 'http://127.0.0.1:8080'), true)
})

test('worker supports adding, persisting, switching, and removing custom sites with isolated sessions', async () => {
  const custom = 'https://overleaf.example.edu.cn'
  const id = 'e'.repeat(24)
  const sessions = []
  const handlers = new Map()
  const settings = { enabled: false }
  const controller = createController({
    panels: { handle: (name, fn) => handlers.set(name, fn) },
    settings: {
      get: async name => name ? settings[name] : { ...settings },
      set: async (name, value) => { settings[name] = value },
      onDidChange: () => ({ dispose() {} })
    }
  }, {
    open: async file => { sessions.push(file); return { context: {}, close: async () => {} } },
    projectsFrom: async (_ctx, origin) => [{ id, name: 'Campus Paper', url: `${origin}/project/${id}` }]
  })
  try {
    await controller.bootstrap()
    const added = await handlers.get('site.addCustom')({ url: custom + '/login' })
    assert.equal(added.ok, true)
    assert.equal(added.value.site, custom)
    assert.deepEqual(added.value.customSites, [custom])
    assert.equal(added.value.projects[0].url, `${custom}/project/${id}`)
    assert.equal(projectId(`${custom}/project/${id}`), id)
    assert.notEqual(defaultSession(custom), defaultSession(SITE))
    assert.equal(sessions.at(-1), defaultSession(custom))

    const removed = await handlers.get('site.removeCustom')({ url: custom })
    assert.equal(removed.ok, true)
    assert.equal(removed.value.site, SITE)
    assert.deepEqual(removed.value.customSites, [])
    assert.throws(() => projectId(`${custom}/project/${id}`))
  } finally { await controller.dispose() }
})

test('LoginFlow opens a self-hosted Overleaf-compatible custom site in Chromium and completes login', async () => {
  const id = 'f'.repeat(24)
  let loggedIn = false
  const server = http.createServer((req, res) => {
    if (req.url === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<html><body><h1>Self-hosted Overleaf</h1></body></html>')
      return
    }
    if (req.url === '/project') {
      if (!loggedIn) { res.writeHead(302, { Location: '/login' }); res.end(); return }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<html><head><meta name="ol-user_id" content="${id}"></head></html>`)
      return
    }
    res.writeHead(404); res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  let saved = null
  const flow = new LoginFlow({
    sessionFile: path.join(testState, 'custom-selfhost.json'),
    site: origin,
    save: async (_file, value) => { saved = value }
  })
  try {
    const first = await flow.begin()
    assert.equal(first.phase, 'waiting')
    assert.equal(first.origin, origin)
    assert.match(first.image, /^data:image\/jpeg;base64,/)
    loggedIn = true
    flow.lastCheck = 0
    const done = await flow.poll(first.flowId)
    assert.equal(done.phase, 'authenticated')
    assert.ok(saved)
  } finally {
    await flow.close()
    await new Promise(resolve => server.close(resolve))
  }
})
