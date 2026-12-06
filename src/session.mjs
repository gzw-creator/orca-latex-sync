import { chromium } from 'playwright'
import { mkdir, chmod, readFile, writeFile, rename, stat } from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'

export const SITE = 'https://latex.cstcloud.cn'
export const OVERLEAF = 'https://www.overleaf.com'
export const SITE_NAMES = Object.freeze({ [SITE]: '中国科技云', [OVERLEAF]: 'Overleaf' })
export const stateDir = () => path.join(process.env.XDG_STATE_HOME || path.join(homedir(), '.local/state'), 'cstcloud-latex-sync')
export const defaultSession = (site = SITE) => path.join(stateDir(), site === OVERLEAF ? 'overleaf-session.json' : 'session.json')

export function projectId(url) {
  const parsed = new URL(url)
  if (!Object.hasOwn(SITE_NAMES, parsed.origin) || parsed.username || parsed.password || !/^\/project\/[a-f\d]{24}\/?$/i.test(parsed.pathname) || parsed.search || parsed.hash) throw Error('请提供科技云或 Overleaf 的 /project/<24位ID> 项目 URL。')
  return parsed.pathname.split('/')[2]
}

export function proxyOptions(env = process.env) {
  const raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy
  if (!raw) return {}
  const p = new URL(raw)
  if (!['http:', 'https:', 'socks5:'].includes(p.protocol)) throw Error('不支持的浏览器代理协议。')
  return { proxy: { server: p.protocol + '//' + p.host, ...(p.username ? { username: decodeURIComponent(p.username) } : {}), ...(p.password ? { password: decodeURIComponent(p.password) } : {}), bypass: 'localhost,127.0.0.1' } }
}

export async function savePrivate(file, data) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.tmp-' + randomUUID()
  await writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' })
  await chmod(temp, 0o600)
  await rename(temp, file)
}

export async function readSession(file) {
  const info = await stat(file)
  if (process.platform !== 'win32' && (info.mode & 0o077)) throw Error('会话文件权限不安全，请在面板中退出后重新登录。')
  const value = JSON.parse(await readFile(file, 'utf8'))
  if (!Array.isArray(value.cookies) || !Array.isArray(value.origins)) throw Error('无效的浏览器会话文件。')
  return value
}

export async function launchBrowser(options = {}, browserType = chromium) {
  const base = { headless: true, args: ['--disable-gpu'], ...proxyOptions(), ...options }
  try {
    return await browserType.launch(base)
  } catch (firstError) {
    if (browserType !== chromium || base.channel || base.executablePath) throw firstError
    for (const channel of ['chrome', 'msedge']) {
      try { return await browserType.launch({ ...base, channel }) }
      catch { /* Try next installed system browser. */ }
    }
    throw firstError
  }
}

export async function openSession(file = defaultSession(), { headless = true } = {}) {
  const storageState = await readSession(file)
  const browser = await launchBrowser({ headless })
  try {
    const context = await browser.newContext({ storageState })
    return { browser, context, close: () => browser.close() }
  } catch (e) { await browser.close(); throw e }
}

export async function authenticated(context, site = SITE) {
  const response = await context.request.get(`${site}/project`, { maxRedirects: 0, timeout: 5000 })
  if (response.status() !== 200) return false
  // Verify an actual authenticated user id in the server HTML, never merely a Cookie or URL.
  const html = await response.text()
  if ([...html.matchAll(/<meta\b[^>]*>/gi)].some(([tag]) => /name=["']ol-user_id["']/.test(tag) && /content=["'](?:&quot;)?[a-f\d]{24}(?:&quot;)?["']/i.test(tag))) return true
  // Deployments may omit or rename the HTML metadata. The authenticated JSON
  // endpoint is authoritative too, including accounts with zero projects.
  const api = await context.request.get(`${site}/user/projects`, { maxRedirects: 0, timeout: 5000 })
  if (api.status() !== 200 || !(api.headers()['content-type'] || '').includes('application/json')) return false
  const data = await api.json()
  return Array.isArray(data?.projects) && data.projects.every(p => /^[a-f\d]{24}$/i.test(p._id || p.id || '') && typeof p.name === 'string')
}
