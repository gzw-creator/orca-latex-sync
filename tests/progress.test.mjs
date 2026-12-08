import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { createController } from '../src/worker.mjs'
import { SyncEngine, initializeLocal } from '../src/sync.mjs'
import { SITE } from '../src/session.mjs'

const id = '0123456789abcdef01234567'
const projectRow = { id, name: 'Paper', url: `${SITE}/project/${id}` }

function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

test('controller reports monotonic determinate operation progress during pull and create', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'latex-progress-unit-'))
  try {
    const handlers = new Map()
    const settings = { enabled: false }
    const orca = {
      panels: { handle: (name, fn) => handlers.set(name, fn) },
      settings: {
        get: async name => name ? settings[name] : { ...settings },
        set: async (name, value) => { settings[name] = value },
        onDidChange: () => ({ dispose() {} })
      }
    }
    const step1 = deferred()
    const step2 = deferred()
    const reachedStep1 = deferred()
    const reachedStep2 = deferred()
    class Remote {
      constructor() { this.docs = new Map([['main.tex', '1'], ['sec.tex', '2']]) }
      async connect() { return [...this.docs.keys()] }
      async read(name) {
        if (name === 'main.tex') { reachedStep1.resolve(); await step1.promise }
        if (name === 'sec.tex') { reachedStep2.resolve(); await step2.promise }
        return { text: `% ${name}\n`, version: 1 }
      }
      async close() {}
    }
    class Engine {
      async start(_expected, options) {
        options?.onProgress?.({ phase: 'reconciling', completed: 1, total: 2, percent: 50, detail: 'main.tex', determinate: true })
        options?.onProgress?.({ phase: 'reconciling', completed: 2, total: 2, percent: 100, detail: null, determinate: true })
      }
      async stop() {}
      snapshot() { return { running: true, files: {}, progress: null } }
    }
    const controller = createController(orca, {
      Remote,
      Engine,
      pull: initializeLocal,
      open: async () => ({ context: {}, close: async () => {} }),
      projectsFrom: async () => [projectRow]
    })
    try {
      await controller.bootstrap()
      const bindPromise = handlers.get('project.bind')({ projectId: id, localDir: dir, overwrite: true })
      await reachedStep1.promise
      const mid1 = (await handlers.get('app.status')()).value.operation
      assert.equal(mid1.action, 'pull')
      assert.equal(mid1.phase, 'pulling')
      assert.equal(mid1.completed, 0)
      assert.equal(mid1.total, 2)
      assert.equal(mid1.detail, 'main.tex')
      assert.equal(mid1.determinate, true)
      step1.resolve()

      await reachedStep2.promise
      const mid2 = (await handlers.get('app.status')()).value.operation
      assert.equal(mid2.action, 'pull')
      assert.equal(mid2.completed, 1)
      assert.equal(mid2.total, 2)
      assert.equal(mid2.detail, 'sec.tex')
      assert.ok(mid2.percent > mid1.percent)
      step2.resolve()

      const done = await bindPromise
      assert.equal(done.ok, true)
      assert.equal((await handlers.get('app.status')()).value.operation, null)
    } finally { await controller.dispose() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('SyncEngine computes determinate progress across active sync batch and clears on completion', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'latex-sync-progress-'))
  try {
    await writeFile(path.join(dir, 'main.tex'), 'v1\n')
    await writeFile(path.join(dir, 'sec.tex'), 's1\n')
    const docs = new Map([['main.tex', { text: 'v1\n', version: 1 }], ['sec.tex', { text: 's1\n', version: 1 }]])
    const remote = {
      docs: new Map([['main.tex', '1'], ['sec.tex', '2']]),
      async connect() { return [...this.docs.keys()] },
      async read(name) { return { ...docs.get(name) } },
      async write(name, text) { const next = { text, version: docs.get(name).version + 1 }; docs.set(name, next); return next },
      async close() {}
    }
    const engine = new SyncEngine({ root: dir, remote, stateFile: path.join(dir, '.state.json'), debounceMs: 1000, pollMs: 60000 })
    try {
      await engine.start()
      assert.equal(engine.snapshot().progress, null)
      engine.record('main.tex', { state: 'syncing' })
      engine.record('sec.tex', { state: 'pending' })
      const active = engine.snapshot().progress
      assert.equal(active.determinate, true)
      assert.equal(active.total, 2)
      assert.equal(active.completed, 0)
      assert.equal(active.detail, 'main.tex')
      assert.ok(active.percent > 20 && active.percent < 90)

      engine.record('main.tex', { state: 'synced', at: new Date().toISOString() })
      const half = engine.snapshot().progress
      assert.equal(half.completed, 1)
      assert.equal(half.total, 2)
      assert.ok(half.percent > active.percent)

      engine.record('sec.tex', { state: 'synced', at: new Date().toISOString() })
      assert.equal(engine.snapshot().progress, null)
    } finally { await engine.stop() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('panel polls live operation progress and aligns the bottom progress line determinately', async () => {
  const html = await readFile(new URL('../src/panel.html', import.meta.url), 'utf8')
  const js = await readFile(new URL('../src/panel.js', import.meta.url), 'utf8')
  const css = await readFile(new URL('../src/panel.css', import.meta.url), 'utf8')
  const finishPull = deferred()
  let liveOperation = null
  let app = {
    site: SITE,
    account: { phase: 'authenticated', message: '已登录 · 1 个项目' },
    projects: [projectRow],
    binding: { localDir: '', projectUrl: '' },
    sync: { running: false, files: {}, progress: null },
    operation: null
  }
  const server = http.createServer((req, res) => {
    const [type, body] = req.url === '/panel.js' ? ['text/javascript', js]
      : req.url === '/panel.css' ? ['text/css', css]
      : ['text/html', html]
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
    res.end(body)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/`
  let browser
  try {
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage()
    await page.exposeFunction('__request', async (method) => {
      if (method === 'app.status') return { ok: true, value: { ...app, operation: liveOperation } }
      if (method === 'project.bind') {
        liveOperation = { id: 'op-1', action: 'pull', phase: 'pulling', percent: 42, completed: 2, total: 5, detail: 'chapters/intro.tex', determinate: true }
        await finishPull.promise
        liveOperation = null
        app = {
          ...app,
          binding: { localDir: '/tmp/paper', projectUrl: projectRow.url },
          sync: {
            running: true,
            files: { 'main.tex': { state: 'syncing' } },
            progress: { phase: 'syncing', completed: 1, total: 2, percent: 68, detail: 'main.tex', determinate: true }
          }
        }
        return { ok: true, value: { ...app, operation: null } }
      }
      return { ok: true, value: app }
    })
    await page.addInitScript(() => { window.orca = { plugin: { request: (m, i) => window.__request(m, i) } } })
    await page.goto(url)
    await page.getByRole('button', { name: 'Pull project', exact: true }).click()
    const pull = page.getByRole('dialog', { name: 'Pull project', exact: true })
    await pull.getByLabel('Remote project').selectOption(id)
    await pull.getByLabel('Local folder').fill('/tmp/paper')
    await pull.getByRole('button', { name: 'Pull', exact: true }).click()

    const bar = pull.getByRole('progressbar', { name: 'Pulling project files', exact: true })
    await bar.waitFor()
    await page.waitForFunction(() => document.getElementById('operationProgress')?.getAttribute('aria-valuenow') === '42')
    assert.equal(await bar.getAttribute('data-mode'), 'determinate')
    assert.equal(await bar.evaluate(el => el.style.getPropertyValue('--progress')), '42%')
    assert.match(await pull.locator('#pullStatus').textContent(), /42%.*2\/5.*chapters\/intro\.tex/)

    liveOperation = { id: 'op-1', action: 'pull', phase: 'starting_sync', percent: 88, completed: 4, total: 5, detail: 'main.tex', determinate: true }
    await page.waitForFunction(() => document.getElementById('operationProgress')?.getAttribute('aria-valuenow') === '88')
    assert.equal(await bar.evaluate(el => el.style.getPropertyValue('--progress')), '88%')

    finishPull.resolve()
    await page.getByText('Pull complete. Two-way sync is running.', { exact: true }).waitFor()
    const syncBar = page.getByRole('progressbar', { name: 'Syncing project files', exact: true })
    await syncBar.waitFor()
    assert.equal(await syncBar.getAttribute('data-mode'), 'determinate')
    assert.equal(await syncBar.getAttribute('aria-valuenow'), '68')
    const syncText = page.locator('#syncProgressText')
    await syncText.waitFor({ state: 'visible' })
    assert.match(await syncText.textContent(), /68%.*1\/2.*main\.tex/)
  } finally {
    await browser?.close()
    await new Promise(resolve => server.close(resolve))
  }
})
