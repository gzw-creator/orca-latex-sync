import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

test('panel login dialog closes on success and all project names appear automatically', { timeout: 30000 }, async () => {
  const server = createServer(async (req, res) => {
    const name = { '/': 'panel.html', '/panel.js': 'panel.js', '/panel.css': 'panel.css' }[req.url]
    if (!name) return res.writeHead(404).end()
    res.setHeader('content-type', name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'text/javascript')
    res.end(await readFile(new URL('../src/' + name, import.meta.url)))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  let browser
  try {
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ viewport: { width: 600, height: 1000 } })
    let finish = false
    let finishCreate, finishPull, finishUpload, releaseStatus, statusStarted
    let holdStatus = false
    const createGate = new Promise(resolve => { finishCreate = resolve })
    const pullGate = new Promise(resolve => { finishPull = resolve })
    const uploadGate = new Promise(resolve => { finishUpload = resolve })
    const statusGate = new Promise(resolve => { releaseStatus = resolve })
    const statusRequested = new Promise(resolve => { statusStarted = resolve })
    const inputs = []
    let resolveTab
    const tabForwarded = new Promise(resolve => { resolveTab = resolve })
    const projects = Array.from({ length: 60 }, (_, n) => ({ id: n.toString(16).padStart(24, '0'), name: n === 0 ? '<script>not-html</script>' : '论文 ' + n, url: 'https://latex.cstcloud.cn/project/' + n.toString(16).padStart(24, '0') }))
    let app = { account: { phase: 'signed_out', message: '请先登录中国科技云。' }, projects: [], binding: { localDir: '', projectUrl: '' }, sync: { running: false, files: {} } }
    const screenshot = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="720"><rect width="480" height="720" fill="white"/></svg>').toString('base64')
    const frame = { phase: 'waiting', flowId: 'flow', origin: 'https://aai.cstcloud.net', viewport: { width: 480, height: 720 }, image: screenshot }
    await page.exposeFunction('bridge', async (method, data) => {
      let value
      if (method === 'auth.begin') value = frame
      else if (method === 'app.status' && holdStatus) {
        holdStatus = false
        statusStarted()
        await statusGate
        value = app
      }
      else if (method === 'site.select') {
        assert.equal(data.site, 'https://www.overleaf.com')
        app = { ...app, site: data.site, account: { phase: 'signed_out', message: '请先登录 Overleaf。' }, projects: [] }
        value = app
      }
      else if (method === 'directories.list') {
        assert.ok(!Object.hasOwn(data, 'directory') || typeof data.directory === 'string')
        const directory = data.directory || '/mnt/data'
        value = {
          directory,
          parent: directory === '/mnt/data' ? '/' : '/mnt/data',
          places: [{ name: '主目录', path: '/home/user' }],
          children: directory === '/mnt/data' ? [{ name: '稿件', path: '/mnt/data/稿件' }] : []
        }
      }
      else if (method === 'project.uploadPreview') {
        assert.equal(data.localDir, '/mnt/data/Draft')
        if (data.projectId) {
          assert.equal(data.projectId, 'a'.repeat(24))
          assert.equal(data.allowEmpty, false)
          value = { token: 'existing', root: data.localDir, name: '稿件', files: ['main.tex'], existing: true }
        } else {
          assert.equal(data.allowEmpty, true)
          value = { token: 'preview', root: data.localDir, name: 'Draft', files: ['main.tex'], bytes: 0, starter: true }
        }
      }
      else if (method === 'directories.create') {
        assert.deepEqual(data, { directory: '/mnt/data', name: 'Draft' })
        value = { directory: '/mnt/data/Draft' }
      }
      else if (method === 'project.upload') {
        if (data.token === 'existing') {
          await uploadGate
          value = { app, project: app.projects.at(-1), warning: null, existing: true }
        } else {
          assert.deepEqual(data, { token: 'preview', name: '稿件' })
          await createGate
          const project = { id: 'a'.repeat(24), name: data.name, url: 'https://latex.cstcloud.cn/project/' + 'a'.repeat(24) }
          app = { ...app, projects: [...projects, project], binding: { localDir: '/mnt/data/Draft', projectUrl: project.url }, sync: { running: true, files: {} } }
          value = { app, project, warning: null }
        }
      }
      else if (method === 'project.bind') {
        assert.deepEqual(data, { localDir: '/mnt/data/Draft', projectId: 'a'.repeat(24), overwrite: true })
        await pullGate
        value = app
      }
      else if (method === 'project.renameBound') {
        assert.equal(data.projectUrl, app.binding.projectUrl)
        assert.equal(data.localDir, '/mnt/data/Draft')
        assert.equal(data.name, 'Renamed Draft')
        app = {
          ...app,
          projects: app.projects.map(project => project.url === data.projectUrl ? { ...project, name: data.name } : project),
          binding: { ...app.binding, localDir: '/mnt/data/Renamed Draft' },
          sync: { ...app.sync, deletion: { id: 'pending-deletion', relative: 'chapters', side: 'remote' } }
        }
        value = { app, warning: null }
      }
      else if (method === 'sync.resolveDeletion') {
        assert.deepEqual(data, { id: 'pending-deletion', decision: 'keep' })
        app = { ...app, sync: { ...app.sync, deletion: null } }
        value = { app, removed: false, recoveryPath: null }
      }
      else if (method === 'binding.history') {
        value = [{ id: 'past', name: 'Past project', localDir: '/mnt/data/past', current: false, available: true }]
      }
      else if (method === 'binding.useHistory') {
        assert.deepEqual(data, { id: 'past' })
        const project = { ...projects[0], name: 'Past project' }
        app = { ...app, projects: [project, ...app.projects.slice(1)], binding: { localDir: '/mnt/data/past', projectUrl: project.url },
          sync: { running: true, files: { 'main.tex': { state: 'syncing' } } } }
        value = app
      }
      else if (method === 'auth.input') {
        inputs.push(data)
        await new Promise(resolve => setTimeout(resolve, 100))
        if (data.key === 'Tab') resolveTab()
        value = { accepted: true }
      }
      else if (method === 'auth.poll') {
        if (finish) { app = { ...app, account: { phase: 'authenticated', message: '已登录 · 60 个项目' }, projects }; value = { phase: 'authenticated', app } }
        else value = frame
      } else value = app
      return { ok: true, value }
    })
    await page.addInitScript(() => { window.orca = { plugin: { request: (...args) => window.bridge(...args) } } })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    await page.getByRole('button', { name: 'Sign in to CSTCloud', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('dialog').open)
    await page.locator('#loginScreen').click({ position: { x: 30, y: 40 } })
    await page.keyboard.type('test-input')
    await page.keyboard.press('Tab')
    await page.waitForFunction(() => document.getElementById('loginKeyboard').value === '')
    await tabForwarded
    finish = true
    await page.waitForFunction(() => !document.querySelector('dialog').open && document.getElementById('count').textContent.includes('60'))
    assert.equal(await page.locator('#projects option').count(), 61)
    assert.equal(await page.locator('#projects option').nth(1).textContent(), '<script>not-html</script>')
    assert.ok(inputs.some(i => i.kind === 'click'))
    assert.equal(inputs.filter(i => i.kind === 'text').map(i => i.text).join(''), 'test-input')
    assert.ok(inputs.filter(i => i.kind === 'text').length < 'test-input'.length)
    assert.equal(inputs.at(-1).key, 'Tab')
    assert.equal(await page.locator('#loginScreen').getAttribute('src'), null)
    assert.equal(await page.locator('header #logout').isVisible(), true)
    assert.equal(await page.locator('#login').isVisible(), false)
    await page.getByRole('button', { name: 'New project', exact: true }).click()
    const create = page.getByRole('dialog', { name: 'New project', exact: true })
    await create.getByLabel('New project name').fill('稿件')
    await create.getByRole('button', { name: 'Browse…' }).click()
    const picker = page.getByRole('dialog', { name: 'Choose a folder' })
    await picker.getByRole('button', { name: 'New folder' }).click()
    await picker.getByLabel('Folder name').fill('Draft')
    await picker.getByRole('button', { name: 'Create', exact: true }).click()
    await picker.getByText('/mnt/data/Draft', { exact: true }).waitFor()
    await picker.getByRole('button', { name: 'Choose this folder' }).click()
    assert.equal(await page.locator('#uploadDirectory').inputValue(), '/mnt/data/Draft')
    assert.equal(await picker.isVisible(), false)
    await create.getByRole('button', { name: 'Review', exact: true }).click()
    await page.getByText('main.tex', { exact: true }).waitFor()
    holdStatus = true
    await statusRequested
    await create.getByRole('button', { name: 'Create project', exact: true }).click()
    const creating = create.getByRole('progressbar', { name: 'Creating project', exact: true })
    await creating.waitFor()
    const [dialogBox, lineBox] = await Promise.all([create.boundingBox(), creating.boundingBox()])
    assert.ok(lineBox.y >= dialogBox.y && dialogBox.y + dialogBox.height - lineBox.y < 32)
    finishCreate()
    releaseStatus()
    await page.getByText('Created “稿件”. Two-way sync is running.', { exact: true }).waitFor()
    await page.locator('#operationProgress').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Pull project', exact: true }).click()
    const pull = page.getByRole('dialog', { name: 'Pull project', exact: true })
    assert.equal(await page.locator('#projects').inputValue(), 'a'.repeat(24))
    assert.equal(await pull.getByLabel('Local folder').inputValue(), '/mnt/data/Draft')
    await pull.getByRole('button', { name: 'Pull', exact: true }).click()
    await pull.getByRole('progressbar', { name: 'Pulling project files', exact: true }).waitFor()
    finishPull()
    await page.getByText('Pull complete. Two-way sync is running.', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Rename linked project', exact: true }).click()
    const rename = page.getByRole('dialog', { name: 'Rename linked project' })
    await rename.getByLabel('New name').fill('Renamed Draft')
    await rename.getByText('/mnt/data/Renamed Draft', { exact: true }).waitFor()
    await rename.getByRole('button', { name: 'Rename', exact: true }).click()
    const deletion = page.getByRole('dialog', { name: 'Deletion detected', exact: true })
    await deletion.getByText('Renamed Draft / chapters', { exact: true }).waitFor()
    await deletion.getByRole('button', { name: 'Keep other copy', exact: true }).click()
    await page.getByText('The other copy was kept.', { exact: true }).waitFor()
    assert.equal(await page.locator('#bindingName').textContent(), 'Renamed Draft')
    await page.getByRole('button', { name: 'Binding history', exact: true }).click()
    const history = page.getByRole('dialog', { name: 'Binding history' })
    await history.getByRole('button', { name: /Past project/ }).click()
    await page.getByText('Binding switched.', { exact: true }).waitFor()
    assert.equal(await page.locator('#bindingPath').textContent(), '/mnt/data/past')
    await page.getByRole('progressbar', { name: 'Syncing project files', exact: true }).waitFor()
    app = { ...app, sync: { running: true, files: { 'main.tex': { state: 'synced', at: new Date().toISOString() } } } }
    await page.locator('#operationProgress').waitFor({ state: 'hidden' })
    await page.getByLabel('Language').selectOption('zh')
    await page.getByRole('button', { name: '拉取远程项目', exact: true }).waitFor()
    await page.getByLabel('语言').selectOption('en')
    await page.getByLabel('Project site').selectOption('https://www.overleaf.com')
    await page.getByRole('button', { name: 'Sign in to Overleaf', exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
})
