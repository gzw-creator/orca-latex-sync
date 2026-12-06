import { after, test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { LoginFlow, safeLoginURL, siteStorage } from '../src/login-flow.mjs'
import { normalizeProjects, listProjects } from '../src/projects.mjs'
import { createController } from '../src/worker.mjs'
import { authenticated } from '../src/session.mjs'

const testState = await mkdtemp(path.join(tmpdir(), 'latex-login-state-'))
process.env.XDG_STATE_HOME = testState
after(() => rm(testState, { recursive: true, force: true }))

const id = '0123456789abcdef01234567'
const rows = [{ id, name: '我的论文', url: 'https://latex.cstcloud.cn/project/' + id, accessLevel: 'owner' }]

test('login recognizes authenticated JSON when deployed HTML omits user metadata', async () => {
  let payload = { projects: [] }
  const context = { request: { get: async url => url.endsWith('/project')
    ? { status: () => 200, text: async () => '<html>Projects</html>' }
    : { status: () => 200, headers: () => ({ 'content-type': 'application/json' }), json: async () => payload } } }
  assert.equal(await authenticated(context), true)
  payload = { projects: [{ _id: id, name: 'Paper' }] }
  assert.equal(await authenticated(context), true)
  payload = { error: 'login required' }
  assert.equal(await authenticated(context), false)
})

test('slow authentication probes do not block screenshots or keyboard input', async () => {
  let resolveProbe, typed = ''
  const page = { url: () => 'https://latex.cstcloud.cn/login', isClosed: () => false, goto: async () => {}, screenshot: async () => Buffer.from('image'), keyboard: { insertText: async text => { typed += text } } }
  const context = { route: async () => {}, on: () => {}, newPage: async () => page }
  const flow = new LoginFlow({ sessionFile: '/not-written', chromium: { launch: async () => ({ newContext: async options => { assert.equal(options.deviceScaleFactor, 2); return context }, close: async () => {} }) }, verify: () => new Promise(resolve => { resolveProbe = resolve }) })
  try {
    const first = await flow.begin()
    assert.equal(first.phase, 'waiting')
    await flow.input({ flowId: first.flowId, kind: 'text', text: 'example' })
    assert.equal(typed, 'example')
    assert.equal((await flow.poll(first.flowId)).phase, 'waiting')
  } finally { resolveProbe(false); await flow.close() }
})

test('project names are enumerated without arbitrary limits and invalid response is not an empty list', () => {
  const projects = Array.from({ length: 160 }, (_, n) => ({ _id: n.toString(16).padStart(24, '0'), name: 'project-' + n, accessLevel: 'owner' }))
  assert.equal(normalizeProjects({ projects }).length, 160)
  assert.throws(() => normalizeProjects({ html: 'login' }))
  assert.throws(() => normalizeProjects({ projects: [{ _id: 'bad', name: 'x' }] }))
})

test('listing requires a real session; login redirects are rejected, not treated as no projects', async () => {
  const auth = { status: () => 200, text: async () => `<meta name="ol-user_id" content="${id}">` }
  const context = { request: { get: async url => url.endsWith('/project') ? auth : { status: () => 302 } } }
  await assert.rejects(listProjects(context), { code: 'login_required' })
  context.request.get = async url => url.endsWith('/project') ? auth : { status: () => 200, headers: () => ({ 'content-type': 'application/json' }), json: async () => ({ projects: rows.map(p => ({ _id: p.id, name: p.name, accessLevel: p.accessLevel })) }) }
  assert.deepEqual(await listProjects(context), rows)
})

test('temporary login permits only official HTTPS navigation and persists only site cookies', async () => {
  let verified = false, verifyCalls = 0, saved = null, closed = false, typed = ''
  const page = { url: () => 'https://aai.cstcloud.net/oidc/authorize?state=private', isClosed: () => false, goto: async () => {}, screenshot: async () => Buffer.from('image'), keyboard: { insertText: async text => { typed = text }, press: async () => {} }, mouse: { click: async () => {}, wheel: async () => {} } }
  const context = { route: async () => {}, on: () => {}, newPage: async () => page, pages: () => [page], storageState: async () => ({ cookies: [{ domain: 'latex.cstcloud.cn', value: 'site-secret' }, { domain: 'aai.cstcloud.net', value: 'sso-secret' }], origins: [{ origin: 'https://latex.cstcloud.cn', localStorage: [] }, { origin: 'https://aai.cstcloud.net', localStorage: [] }] }) }
  const browser = { newContext: async () => context, close: async () => { closed = true } }
  const flow = new LoginFlow({ sessionFile: '/not-written', chromium: { launch: async () => browser }, verify: async () => { verifyCalls++; return verified }, save: async (file, value) => { saved = value } })
  const first = await flow.begin()
  assert.equal(first.phase, 'waiting')
  assert.equal(verifyCalls, 0)
  assert.equal(first.origin, 'https://aai.cstcloud.net')
  assert.equal(JSON.stringify(first).includes('state=private'), false)
  await flow.input({ flowId: first.flowId, kind: 'text', text: 'transient' })
  assert.equal(typed, 'transient')
  page.url = () => 'https://evil.test/'
  await assert.rejects(flow.input({ flowId: first.flowId, kind: 'text', text: 'not-sent' }))
  assert.equal(typed, 'transient')
  assert.equal(safeLoginURL('http://aai.cstcloud.net/'), false)
  assert.equal(safeLoginURL('https://latex.cstcloud.cn.evil.test/'), false)
  assert.equal(safeLoginURL('https://u:p@latex.cstcloud.cn/'), false)
  page.url = () => 'https://latex.cstcloud.cn/project'
  verified = true
  const done = await flow.poll(first.flowId)
  assert.equal(done.phase, 'authenticated')
  assert.equal(verifyCalls, 1)
  assert.equal(closed, true)
  assert.equal(saved.cookies.length, 1)
  assert.equal(saved.origins.length, 1)
  assert.equal(JSON.stringify(done).includes('secret'), false)
  assert.deepEqual(siteStorage({ cookies: [], origins: [] }), { cookies: [], origins: [] })
})

test('worker login completion automatically loads projects and binds the selected project without manual session import', async () => {
  const handlers = new Map(), settings = { enabled: false }, events = []
  let loggedIn = false
  const orca = { panels: { handle: (name, fn) => handlers.set(name, fn) }, settings: { get: async name => name ? settings[name] : { ...settings }, set: async (name, value) => { settings[name] = value }, onDidChange: () => ({ dispose() {} }) } }
  class Login {
    constructor() { this.context = {}; }
    async begin() { return { phase: 'waiting', flowId: 'flow' } }
    async poll() { loggedIn = true; this.context = null; return { phase: 'authenticated' } }
    async close() { this.context = null }
  }
  class Remote { async close() {} }
  class Engine { constructor(config) { events.push(config.root) } async start() {} async stop() {} snapshot() { return { running: true, files: {} } } }
  const controller = createController(orca, {
    Login, Remote, Engine,
    open: async () => { if (!loggedIn) throw Object.assign(Error(), { code: 'ENOENT' }); return { context: {}, close: async () => {} } },
    projectsFrom: async () => rows,
    pull: async (remote, root, options) => { events.push(options.skipExisting) }
  })
  try {
    await controller.bootstrap()
    assert.equal((await handlers.get('app.status')()).value.account.phase, 'signed_out')
    await handlers.get('auth.begin')()
    const done = await handlers.get('auth.poll')({ flowId: 'flow' })
    assert.equal(done.value.app.account.phase, 'authenticated')
    assert.deepEqual(done.value.app.projects, rows)
    const bound = await handlers.get('project.bind')({ projectId: id, localDir: '/tmp/latex-binding-unit' })
    assert.equal(bound.ok, true)
    assert.equal(settings.projectUrl, rows[0].url)
    assert.equal(settings.enabled, true)
    assert.equal(bound.value.sync.running, true)
    assert.deepEqual(events, [true, '/tmp/latex-binding-unit'])
    assert.equal((await handlers.get('project.bind')({ projectId: 'another-account', localDir: '/tmp/x' })).ok, false)
  } finally { await controller.dispose() }
})
