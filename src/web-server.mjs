import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFile, mkdir } from 'node:fs/promises'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createController } from './worker.mjs'
import { savePrivate, stateDir } from './session.mjs'

export async function startWeb({ host = '127.0.0.1', port = 8765, directory = stateDir(), controllerFactory = createController } = {}) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const tokenFile = path.join(directory, 'web-token')
  let token
  try { token = JSON.parse(await readFile(tokenFile, 'utf8')); if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw Error('invalid token') }
  catch (error) { if (error.code !== 'ENOENT') throw error; token = randomBytes(32).toString('hex'); await savePrivate(tokenFile, token) }
  const settingsFile = path.join(directory, 'web-settings.json')
  let settings = { enabled: false }
  try { settings = JSON.parse(await readFile(settingsFile, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const handlers = new Map()
  const controller = controllerFactory({
    panels: { handle: (name, fn) => handlers.set(name, fn) },
    settings: {
      get: key => key ? settings[key] : { ...settings },
      set: async (key, value) => { settings[key] = value; await savePrivate(settingsFile, settings) },
      onDidChange: () => ({ dispose() {} })
    }
  })
  const assets = new Map([['/', ['panel.html', 'text/html']], ['/panel.js', ['panel.js', 'text/javascript']], ['/panel.css', ['panel.css', 'text/css']], ['/web-bridge.js', ['web-bridge.js', 'text/javascript']]])
  const source = path.dirname(fileURLToPath(import.meta.url))
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    try {
      if (req.url === '/api/request' && req.method === 'POST') {
        const supplied = Buffer.from(String(req.headers['x-sync-token'] || ''))
        const expected = Buffer.from(token)
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reply(401, { ok: false })
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return reply(403, { ok: false })
        if (!String(req.headers['content-type']).startsWith('application/json')) return reply(415, { ok: false })
        let body = '', bytes = 0
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 65536) return reply(413, { ok: false }); body += chunk }
        let data
        try { data = JSON.parse(body) } catch { return reply(400, { ok: false }) }
        const handler = handlers.get(data.method)
        if (!handler) return reply(404, { ok: false })
        return reply(200, await handler(data.input))
      }
      const asset = assets.get(req.url)
      if (req.method !== 'GET' || !asset) return reply(404, { ok: false })
      let content = await readFile(path.join(source, asset[0]), 'utf8')
      if (req.url === '/') content = content.replace('<script src="panel.js">', '<script src="web-bridge.js"></script><script src="panel.js">')
      res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' }); res.end(content)
    } catch { if (!res.headersSent) reply(500, { ok: false, error: '服务请求失败。' }); else res.end() }
  })
  await controller.bootstrap()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) })
  return { server, token, port: server.address().port, close: async () => { await new Promise(resolve => server.close(resolve)); await controller.dispose() } }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await startWeb({ host: process.env.LATEX_SYNC_HOST || '127.0.0.1', port: Number(process.env.LATEX_SYNC_PORT || 8765) })
  console.log(`latex-sync listening on ${app.server.address().address}:${app.port}`)
  // Token is kept in a private file, never in process arguments or shared logs.
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close().then(() => process.exit(0)) })
}
