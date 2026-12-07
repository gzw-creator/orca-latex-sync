import { randomUUID } from 'node:crypto'
import { SITE, OVERLEAF, authenticated, launchBrowser, loadChromium, savePrivate } from './session.mjs'

const HOSTS = new Set(['latex.cstcloud.cn', 'aai.cstcloud.net', 'passport.escience.cn'])
const VIEWPORT = { width: 480, height: 720 }
const KEYS = new Set(['Enter', 'Tab', 'Shift+Tab', 'Backspace', 'Delete', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Control+A'])

export function safeLoginURL(value, site = SITE) {
  try {
    const url = new URL(value)
    if (url.username || url.password) return false
    if (site === SITE) {
      return url.protocol === 'https:' && !url.port && HOSTS.has(url.hostname)
    }
    if (site === OVERLEAF) {
      return url.protocol === 'https:' && !url.port && url.origin === OVERLEAF
    }
    const target = new URL(site)
    if (url.origin === target.origin) return true
    // Custom institutional/self-hosted Overleaf instances may redirect to an HTTPS SSO provider.
    return url.protocol === 'https:'
  } catch { return false }
}

export function siteStorage(state, site = SITE) {
  const host = new URL(site).hostname
  return {
    cookies: state.cookies.filter(cookie => { const domain = cookie.domain.replace(/^\./, ''); return host === domain || host.endsWith('.' + domain) }),
    origins: state.origins.filter(origin => origin.origin === site)
  }
}

/** A temporary login-only browser. No password fields, cookies or tokens are returned to UI. */
export class LoginFlow {
  constructor({ sessionFile, site = SITE, chromium = null, verify = authenticated, save = savePrivate }) {
    this.sessionFile = sessionFile
    this.site = site
    this.chromium = chromium
    this.verify = verify
    this.save = save
    this.browser = null
    this.context = null
    this.page = null
    this.id = null
    this.lastCheck = 0
    this.phase = 'idle'
    this.probe = null
    this.callbackRetries = 0
  }
  async begin() {
    if (this.context) return this.poll(this.id)
    this.id = randomUUID()
    this.phase = 'waiting'
    try {
      const browserType = this.chromium || await loadChromium()
      this.browser = await launchBrowser({ headless: true }, browserType)
      this.context = await this.browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 })
      await this.context.route('**/*', route => {
        const req = route.request()
        return req.isNavigationRequest() && !req.frame().parentFrame() && !safeLoginURL(req.url(), this.site) ? route.abort('blockedbyclient') : route.continue()
      })
      this.context.on('page', page => { this.page = page })
      this.page = await this.context.newPage()
      await this.page.goto(this.site + (this.site === SITE ? '/oidc/login' : '/login'), { waitUntil: 'domcontentloaded', timeout: 30000 })
      return await this.poll(this.id)
    } catch (error) {
      await this.close()
      if (error?.code === 'playwright_missing') throw error
      throw Error('无法打开登录窗口，请确认 Chromium 已安装且网络可访问所选站点。')
    }
  }
  valid(id) { if (id !== this.id || !this.context) throw Error('登录窗口已过期，请重新打开。') }
  async poll(id) {
    this.valid(id)
    if (!this.page || this.page.isClosed()) this.page = this.context.pages().filter(page => !page.isClosed()).at(-1)
    if (!this.page || !safeLoginURL(this.page.url(), this.site)) throw Error('当前页面不在已确认的官方认证域名内，已停止输入。')
    const url = new URL(this.page.url())
    // Do not probe the target site while the user is on a third-party SSO domain,
    // starting OIDC login, or while /oauth/callback is still in flight — otherwise
    // background /project requests can race with and overwrite the OIDC state cookie.
    const isCallback = url.origin === this.site && /^\/(?:oidc|oauth)\/callback(?:\/|$)/i.test(url.pathname)
    const isApp = url.origin === this.site && /^\/project(?:\/|$)/i.test(url.pathname)
    const isLoginStart = url.origin === this.site && /^\/(?:oidc|oauth)\/login(?:\/|$)/i.test(url.pathname)
    const canProbe = url.origin === this.site && !isCallback && !isLoginStart
    if (canProbe && !this.probe && (isApp || Date.now() - this.lastCheck > 1500)) {
      this.lastCheck = Date.now()
      this.probe = this.verify(this.context, this.site).catch(() => false)
    }
    if (this.probe) {
      const pending = Symbol('pending')
      let timer
      const waitMs = isApp ? 1500 : 40
      const verified = await Promise.race([this.probe, new Promise(resolve => { timer = setTimeout(() => resolve(pending), waitMs) })])
      clearTimeout(timer)
      if (verified !== pending) this.probe = null
      if (verified === true) {
        try { await this.save(this.sessionFile, siteStorage(await this.context.storageState(), this.site)) }
        catch { await this.close(); throw Error('登录已完成，但无法安全保存会话，请检查本地文件权限。') }
        const flowId = this.id
        await this.close()
        this.phase = 'authenticated'
        return { phase: 'authenticated', flowId }
      }
      if (isApp) {
        return { phase: 'waiting', flowId: this.id, origin: url.origin, viewport: VIEWPORT }
      }
    }
    const checkJsonError = async () => {
      if (typeof this.page.evaluate !== 'function') return false
      return await this.page.evaluate(() =>
        document.contentType === 'application/json' ||
        (document.body?.innerText || '').includes('Invalid authorization request state')
      ).catch(() => false)
    }
    if (isCallback) {
      if (await checkJsonError()) {
        if (this.callbackRetries < 2) {
          this.callbackRetries++
          await this.page.goto(this.site + (this.site === SITE ? '/oidc/login' : '/login'), { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
          return { phase: 'waiting', flowId: this.id, origin: this.site, viewport: VIEWPORT }
        }
        throw Error('认证状态已过期，请关闭登录窗口后重试。')
      }
      return { phase: 'waiting', flowId: this.id, origin: this.site, viewport: VIEWPORT }
    }
    const isTransient = async () => {
      try {
        const current = new URL(this.page.url())
        if (current.origin === this.site && (/^\/(?:oidc|oauth)\/callback(?:\/|$)/i.test(current.pathname) || /^\/project(?:\/|$)/i.test(current.pathname))) {
          return true
        }
        return await checkJsonError()
      } catch {}
      return false
    }
    if (isApp || await isTransient()) {
      return { phase: 'waiting', flowId: this.id, origin: this.site, viewport: VIEWPORT }
    }
    let image
    try { image = await this.page.screenshot({ type: 'jpeg', quality: 92, timeout: 2000 }) }
    catch { throw Error('登录页面正在跳转，请稍后重试。') }
    // Re-check after screenshot in case the page navigated into /oauth/callback during capture.
    if (await isTransient()) {
      return { phase: 'waiting', flowId: this.id, origin: this.site, viewport: VIEWPORT }
    }
    return { phase: 'waiting', flowId: this.id, origin: url.origin, viewport: VIEWPORT, image: 'data:image/jpeg;base64,' + image.toString('base64') }
  }
  async input({ flowId, kind, x, y, text, key, deltaY } = {}) {
    this.valid(flowId)
    if (!this.page || !safeLoginURL(this.page.url(), this.site)) throw Error('已停止向未知域名发送输入。')
    const url = new URL(this.page.url())
    if (url.origin === this.site && /^\/project(?:\/|$)/.test(url.pathname)) return { accepted: false }
    if (kind === 'click' && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < VIEWPORT.width && y < VIEWPORT.height) await this.page.mouse.click(x, y)
    else if (kind === 'text' && typeof text === 'string' && text.length <= 2048) await this.page.keyboard.insertText(text)
    else if (kind === 'key' && KEYS.has(key)) await this.page.keyboard.press(key)
    else if (kind === 'scroll' && Number.isFinite(deltaY)) await this.page.mouse.wheel(0, Math.max(-800, Math.min(800, deltaY)))
    else throw Error('不支持的登录窗口操作。')
    return { accepted: true }
  }
  async close() {
    const browser = this.browser
    this.probe = null
    this.browser = this.context = this.page = null
    if (browser) await browser.close().catch(() => {})
    if (this.phase !== 'authenticated') this.phase = 'idle'
  }
}
