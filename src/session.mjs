import { mkdir, chmod, readFile, writeFile, rename, stat } from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'

let cachedChromium = null

export async function loadChromium() {
  if (cachedChromium) return cachedChromium
  for (const specifier of ['playwright', 'playwright-core']) {
    try {
      const mod = await import(specifier)
      if (mod?.chromium) {
        cachedChromium = mod.chromium
        return cachedChromium
      }
    } catch { /* Try next Playwright package. */ }
  }
  const error = Error(
    '未检测到 Playwright 运行时，无法启动登录或同步浏览器。请从 GitHub Release 下载带依赖的完整安装包，或在插件目录执行 npm install --omit=dev 后重试。'
  )
  error.code = 'playwright_missing'
  throw error
}

export const SITE = 'https://latex.cstcloud.cn'
export const OVERLEAF = 'https://www.overleaf.com'
export const SITE_NAMES = Object.freeze({ [SITE]: '中国科技云', [OVERLEAF]: 'Overleaf' })
export const stateDir = () => path.join(process.env.XDG_STATE_HOME || path.join(homedir(), '.local/state'), 'cstcloud-latex-sync')
export const customSitesFile = () => path.join(stateDir(), 'custom-sites.json')

const registeredCustomSites = new Set()

export function normalizeSiteOrigin(raw) {
  if (typeof raw !== 'string') throw Error('请输入有效的站点 URL（例如 https://overleaf.example.edu.cn）。')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 512) throw Error('请输入有效的站点 URL（例如 https://overleaf.example.edu.cn）。')
  let parsed
  try { parsed = new URL(trimmed) } catch { throw Error('站点 URL 格式无效，请包含 https:// 前缀。') }
  if (parsed.username || parsed.password) throw Error('站点 URL 不能包含用户名或密码。')
  const isLocalHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw Error('自定义站点必须使用 https://（仅本机自托管允许 http://localhost 或 http://127.0.0.1）。')
  }
  return parsed.origin
}

export function registerCustomSite(origin) {
  const normalized = normalizeSiteOrigin(origin)
  if (!Object.hasOwn(SITE_NAMES, normalized)) registeredCustomSites.add(normalized)
  return normalized
}

export function unregisterCustomSite(origin) {
  registeredCustomSites.delete(origin)
}

export function isKnownSite(origin) {
  return Object.hasOwn(SITE_NAMES, origin) || registeredCustomSites.has(origin)
}

export function siteDisplayName(origin) {
  if (Object.hasOwn(SITE_NAMES, origin)) return SITE_NAMES[origin]
  try { return new URL(origin).host } catch { return String(origin || '') }
}

export async function loadCustomSites(file = customSitesFile()) {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (!Array.isArray(raw)) return []
    const list = []
    for (const item of raw) {
      try {
        const origin = registerCustomSite(item)
        if (!Object.hasOwn(SITE_NAMES, origin) && !list.includes(origin)) list.push(origin)
      } catch { /* Skip invalid custom site entry. */ }
    }
    return list
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

export async function saveCustomSites(sites, file = customSitesFile()) {
  const unique = []
  for (const item of sites) {
    const origin = registerCustomSite(item)
    if (!Object.hasOwn(SITE_NAMES, origin) && !unique.includes(origin)) unique.push(origin)
  }
  await savePrivate(file, unique)
  return unique
}

export const defaultSession = (site = SITE) => {
  if (site === SITE) return path.join(stateDir(), 'session.json')
  if (site === OVERLEAF) return path.join(stateDir(), 'overleaf-session.json')
  const key = createHash('sha256').update(String(site)).digest('hex').slice(0, 12)
  return path.join(stateDir(), `custom-${key}-session.json`)
}

export function projectId(url, allowedOrigin) {
  const parsed = new URL(url)
  const allowed = isKnownSite(parsed.origin) || (allowedOrigin && parsed.origin === allowedOrigin)
  if (!allowed || parsed.username || parsed.password || !/^\/project\/[a-f\d]{24}\/?$/i.test(parsed.pathname) || parsed.search || parsed.hash) throw Error('请提供已配置站点的 /project/<24位ID> 项目 URL。')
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

export async function launchBrowser(options = {}, browserType = null) {
  const resolvedBrowser = browserType || await loadChromium()
  const isDefaultBrowser = !browserType || resolvedBrowser === cachedChromium
  const base = { headless: true, args: ['--disable-gpu'], ...proxyOptions(), ...options }
  try {
    return await resolvedBrowser.launch(base)
  } catch (firstError) {
    if (!isDefaultBrowser || base.channel || base.executablePath) throw firstError
    for (const channel of ['chrome', 'msedge']) {
      try { return await resolvedBrowser.launch({ ...base, channel }) }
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
