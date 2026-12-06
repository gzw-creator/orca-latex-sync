import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { startWeb } from '../src/web-server.mjs'

test('Web transport authenticates requests, restores settings and renders in Chromium', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'latex-web-'))
  let app, browser
  const controllerFactory = orca => {
    orca.panels.handle('app.status', () => ({ ok: true, value: { account: { phase: 'signed_out', message: '请先登录中国科技云。' }, projects: [], binding: {}, sync: { running: false, files: {} } } }))
    orca.panels.handle('test.set', async () => { await orca.settings.set('localDir', '/tmp/example'); return { ok: true } })
    orca.panels.handle('test.get', async () => ({ ok: true, value: await orca.settings.get() }))
    return { bootstrap: async () => {}, dispose: async () => {} }
  }
  try {
    app = await startWeb({ port: 0, directory, controllerFactory })
    let base = `http://127.0.0.1:${app.port}`
    const call = (method, extra = {}) => fetch(base + '/api/request', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sync-Token': app.token, ...extra }, body: JSON.stringify({ method }) })
    assert.equal((await fetch(base + '/api/request', { method: 'POST' })).status, 401)
    assert.equal((await call('app.status', { Origin: 'https://evil.example' })).status, 403)
    assert.equal((await call('missing')).status, 404)
    await call('test.set')
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage()
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.goto(base + '/#token=' + app.token)
    await page.getByText('Sign in to CSTCloud.', { exact: true }).waitFor()
    assert.equal(new URL(page.url()).hash, '')
    assert.equal(await page.locator('#login').isVisible(), true)
    assert.deepEqual(errors, [])
    const token = app.token
    await browser.close(); browser = null
    await app.close(); app = await startWeb({ port: 0, directory, controllerFactory })
    base = `http://127.0.0.1:${app.port}`
    assert.equal(app.token, token)
    assert.equal((await (await call('test.get')).json()).value.localDir, '/tmp/example')
  } finally { await browser?.close(); await app?.close(); await rm(directory, { recursive: true, force: true }) }
})
