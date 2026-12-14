import { SITE, OVERLEAF, projectId, authenticated } from './session.mjs'
import { textPatch } from './ot.mjs'
import { projectStatus, projectRequestHeaders } from './projects.mjs'

export class SyncError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

export const SYNC_DOC_RE = /\.(?:tex|bib|cls|sty|bst|ltx|dtx|ins|def|cfg|clo|tikz|pgf|bbx|cbx|lbx|txt|md)$/i
export const SYNC_ASSET_RE = /\.(?:pdf|png|jpe?g|gif|svg|webp|eps|ps)$/i
const MAX_BINARY_BYTES = 50 * 1024 * 1024

export function flattenTree(project, { all = false } = {}) {
  const docs = new Map()
  const visit = (folder, prefix = '') => {
    for (const doc of folder.docs || []) {
      const name = prefix + doc.name
      if (all || SYNC_DOC_RE.test(name)) docs.set(name, String(doc._id))
    }
    for (const child of folder.folders || []) visit(child, prefix + child.name + '/')
  }
  const roots = project.rootFolder
  for (const root of Array.isArray(roots) ? roots : roots ? [roots] : []) visit(root)
  return docs
}

export function flattenFiles(project) {
  const files = new Map()
  const visit = (folder, prefix = '') => {
    const folderId = typeof folder?._id === 'string' && /^[a-f\d]{24}$/i.test(folder._id) ? folder._id : ''
    for (const file of folder.fileRefs || []) {
      if (typeof file?.name !== 'string' || !file.name || /[/\\]/.test(file.name) || ['.', '..'].includes(file.name)) continue
      const id = String(file._id || '')
      if (!/^[a-f\d]{24}$/i.test(id)) continue
      files.set(prefix + file.name, { id, folderId, name: file.name })
    }
    for (const child of folder.folders || []) {
      if (typeof child?.name !== 'string' || !child.name || /[/\\]/.test(child.name) || ['.', '..'].includes(child.name)) continue
      visit(child, prefix + child.name + '/')
    }
  }
  const roots = project.rootFolder
  for (const root of Array.isArray(roots) ? roots : roots ? [roots] : []) visit(root)
  return files
}

function mimeTypeFor(filename) {
  const ext = filename.split('.').pop()?.toLowerCase()
  return {
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    webp: 'image/webp',
    eps: 'application/postscript',
    ps: 'application/postscript',
    ttf: 'font/ttf',
    otf: 'font/otf',
    woff: 'font/woff',
    woff2: 'font/woff2'
  }[ext] || 'application/octet-stream'
}

function flattenFolders(project) {
  const folders = new Map()
  const visit = (folder, parent) => {
    for (const child of folder.folders || []) {
      if (typeof child.name !== 'string' || !child.name || /[/\\]/.test(child.name) || ['.', '..'].includes(child.name)) continue
      const name = parent ? parent + '/' + child.name : child.name
      if (/^[a-f\d]{24}$/i.test(child._id || '')) folders.set(name, child._id)
      visit(child, name)
    }
  }
  const roots = Array.isArray(project.rootFolder) ? project.rootFolder : [project.rootFolder]
  for (const root of roots.filter(Boolean)) visit(root, '')
  return folders
}

/** Uses the site's shipped Socket.IO client and its native document version/OT protocol. */
export class OverleafRemote {
  constructor(context, url) { this.context = context; this.id = projectId(url); this.site = new URL(url).origin; this.page = null; this.docs = new Map(); this.files = new Map(); this.folders = new Map(); this.projectName = null; this.rootFolderId = ''; this.isEmpty = false }
  async connect({ allowEmpty = false, allDocuments = false } = {}) {
    if (!await authenticated(this.context, this.site)) throw new SyncError('login_required', '登录已失效，请重新登录。')
    this.page = await this.context.newPage()
    const fallback = this.site === OVERLEAF ? '?ws=fallback' : ''
    await this.page.goto(`${this.site}/project/${this.id}${fallback}`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await this.page.waitForFunction(() => typeof window.io?.connect === 'function', { timeout: 30000 })
    const result = await this.readTree()
    this.projectName = typeof result.project?.name === 'string' ? result.project.name : null
    const roots = Array.isArray(result.project.rootFolder) ? result.project.rootFolder : result.project.rootFolder ? [result.project.rootFolder] : []
    this.rootFolderId = typeof roots[0]?._id === 'string' ? roots[0]._id : ''
    this.docs = flattenTree(result.project, { all: allDocuments })
    this.files = flattenFiles(result.project)
    this.folders = flattenFolders(result.project)
    this.isEmpty = roots.every(root => !(root?.docs?.length) && !(root?.fileRefs?.length) && !(root?.folders?.length))
    this.owner = result.permissions === 'owner'
    if (!allowEmpty && !this.docs.size && !this.files.size) throw new SyncError('no_tex', '远端项目中没有可同步的文件。')
    return [...this.docs.keys()]
  }
  async readTree(inspect = false) {
    const result = await this.page.evaluate(async ({ id, inspect }) => {
      const meta = name => document.querySelector(`meta[name="${name}"]`)?.content
      const address = new URL(meta('ol-wsUrl') || '/socket.io', location.origin)
      if (address.origin !== location.origin) throw Error('unsupported_socket_origin')
      const socket = window.io.connect(address.origin, {
        query: 'projectId=' + id,
        resource: address.pathname.replace(/^\//, ''),
        'auto connect': false, 'force new connection': true, reconnect: false, 'connect timeout': 15000,
        path: address.pathname, autoConnect: false, forceNew: true, reconnection: false, timeout: 15000
      })
      if (!inspect) {
        window.__cstSync = { socket, broken: false }
        socket.on('disconnect', () => { window.__cstSync.broken = true })
      }
      return new Promise(resolve => {
        let finished = false
        const timer = setTimeout(() => finish({ error: 'join_timeout' }), 20000)
        function finish(value) {
          if (finished) return
          finished = true
          clearTimeout(timer)
          if (inspect) { try { socket.disconnect() } catch {} }
          resolve(value)
        }
        socket.on('joinProjectResponse', data => finish({ project: data.project, permissions: data.permissionsLevel }))
        socket.on('connectionRejected', () => finish({ error: 'join_rejected' }))
        socket.on('error', () => finish({ error: 'socket_error' }))
        socket.on('connect_failed', () => finish({ error: 'socket_error' }))
        socket.on('connect_error', () => finish({ error: 'socket_error' }))
        // Legacy clients connect through .socket; the newer client uses .connect directly.
        if (socket.socket?.connect) socket.socket.connect()
        else socket.connect()
      })
    }, { id: this.id, inspect })
    if (result.error || !result.project) throw new SyncError('protocol_unverified', '无法加入项目或站点协议不兼容，尚未写入远端。')
    if (!['owner', 'readAndWrite'].includes(result.permissions)) throw new SyncError('read_only', '该项目未授予写入权限。')
    return result
  }
  async lifecycle() {
    const { status, name } = await projectStatus(this.context, this.site, this.id)
    if (status === 'active' && typeof name === 'string') this.projectName = name
    return status
  }
  async inspectFolders() { return flattenFolders((await this.readTree(true)).project) }
  async inspectEntries() {
    const { project } = await this.readTree(true)
    return { docs: flattenTree(project), files: flattenFiles(project) }
  }
  async refreshForceTree() {
    const { project } = await this.readTree(true)
    this.docs = flattenTree(project, { all: true })
    this.files = flattenFiles(project)
    this.folders = flattenFolders(project)
  }
  async removeEntry(kind, id) {
    if (!['doc', 'file'].includes(kind) || !/^[a-f\d]{24}$/i.test(id)) throw Error('Invalid remote file')
    await this.changeStructure('delete', `/project/${this.id}/${kind}/${id}`)
  }
  async trashProject() { return this.changeStructure('post', `/project/${this.id}/trash`) }
  async removeFolder(id) {
    if (!/^[a-f\d]{24}$/i.test(id)) throw Error('Invalid folder ID')
    return this.changeStructure('delete', `/project/${this.id}/folder/${id}`)
  }
  async changeStructure(method, route) {
    const headers = await projectRequestHeaders(this.context, this.site)
    const response = await this.context.request[method](this.site + route, { headers, maxRedirects: 0, timeout: 12000 })
    if (![200, 204].includes(response.status())) throw Error('The remote service did not confirm the deletion.')
  }
  async read(name) {
    const id = this.docs.get(name)
    if (!id) throw new SyncError('unmapped_file', `远端没有对应文档：${name}。`)
    const result = await this.page.evaluate(id => new Promise(resolve => {
      const sync = window.__cstSync
      if (!sync || sync.broken) return resolve({ error: 'disconnected' })
      const timer = setTimeout(() => resolve({ error: 'timeout' }), 12000)
      sync.socket.emit('joinDoc', id, -1, {}, (error, lines, version, ops, ranges, type) => {
        clearTimeout(timer)
        if (error || !Array.isArray(lines) || !Number.isInteger(version)) return resolve({ error: 'read_failed' })
        if (type && type !== 'sharejs-text-ot') return resolve({ error: 'unsupported_ot' })
        try { resolve({ text: lines.map(line => decodeURIComponent(escape(line))).join('\n'), version }) }
        catch { resolve({ error: 'unsupported_encoding' }) }
      })
    }), id)
    if (result.error) throw new SyncError(result.error, '读取远端文档失败或文档协议不兼容。')
    return result
  }
  async write(name, text, expected) {
    const current = await this.read(name)
    if (current.text !== expected.text || current.version !== expected.version) throw new SyncError('conflict', `远端已变化，暂停同步：${name}`)
    const op = textPatch(current.text, text)
    if (!op.length) return current
    const result = await this.page.evaluate(({ id, version, op }) => new Promise(resolve => {
      const sync = window.__cstSync
      if (!sync || sync.broken) return resolve({ error: 'disconnected' })
      const timer = setTimeout(() => resolve({ error: 'uncertain' }), 12000)
      sync.socket.emit('applyOtUpdate', id, { doc: id, v: version, op }, error => {
        clearTimeout(timer)
        resolve(error ? { error: 'rejected' } : { accepted: true })
      })
    }), { id: this.docs.get(name), version: current.version, op })
    if (result.error) throw new SyncError('uncertain', '写入结果不确定或被拒绝，请检查远端后再继续；不会自动重发。')
    // The queue ack is not a persisted-content acknowledgement. Verify by reading back.
    for (let attempt = 0; attempt < 12; attempt++) {
      const check = await this.read(name)
      if (check.text === text) return check
      if (check.version > current.version) throw new SyncError('conflict', '远端出现并发修改，已暂停该文件。')
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    throw new SyncError('uncertain', '写入后未能确认远端内容，已暂停该文件。')
  }
  async readFile(name) {
    const file = this.files.get(name)
    if (!file) throw new SyncError('unmapped_file', `远端没有对应附件文件：${name}。`)
    const response = await this.context.request.get(`${this.site}/project/${this.id}/file/${file.id}`, { maxRedirects: 0, timeout: 30000 })
    if (response.status() === 302 || response.status() === 401 || response.status() === 403) {
      throw new SyncError('login_required', '登录已失效，请重新登录。')
    }
    if (!response.ok()) throw new SyncError('read_failed', `下载远端文件失败：${name}`)
    const body = await response.body()
    if (body.length > MAX_BINARY_BYTES) throw new SyncError('invalid_file', `远端文件超过 50 MiB 限制：${name}`)
    return body
  }
  async writeFile(name, buffer) {
    const file = this.files.get(name)
    if (!file || !file.folderId) throw new SyncError('unmapped_file', `远端没有对应附件文件：${name}。`)
    return this.uploadFileToFolder(file.folderId, file.name, buffer)
  }
  async resolveUploadTarget(name, kind) {
    const { project } = await this.readTree(true)
    const root = Array.isArray(project.rootFolder) ? project.rootFolder[0] : project.rootFolder
    let folderId = root?._id
    if (!/^[a-f\d]{24}$/i.test(folderId || '')) throw new SyncError('upload_input', '无法确定远端根目录。')
    const docs = flattenTree(project)
    const files = flattenFiles(project)
    const folders = flattenFolders(project)
    if (kind === 'doc' && docs.has(name)) {
      this.docs.set(name, docs.get(name))
      return null
    }
    if (kind === 'file' && files.has(name)) {
      this.files.set(name, files.get(name))
      return null
    }
    const occupied = relative => docs.has(relative) || files.has(relative)
    if (occupied(name) || folders.has(name)) throw new SyncError('conflict', `远端路径已被占用：${name}`)
    const parts = name.split('/')
    const filename = parts.pop()
    let relative = ''
    for (const part of parts) {
      relative = relative ? `${relative}/${part}` : part
      const existing = folders.get(relative)
      if (occupied(relative) || (!existing && this.folders.has(relative))) {
        throw new SyncError('conflict', `远端目录已变化：${relative}`)
      }
      folderId = existing || await this.createFolder(part, folderId)
      this.folders.set(relative, folderId)
    }
    return { folderId, filename }
  }

  async syncFile(name, buffer, expected) {
    let target
    if (expected === undefined) {
      target = await this.resolveUploadTarget(name, 'file')
      if (!target) return null
    } else {
      const previous = this.files.get(name)
      const tree = await this.inspectEntries()
      const current = tree.files.get(name)
      if (!current || current.id !== previous?.id || !(await this.readFile(name)).equals(expected)) {
        throw new SyncError('conflict', `远端附件已变化：${name}`)
      }
      target = { folderId: current.folderId, filename: current.name }
    }
    try {
      await this.uploadFileToFolder(target.folderId, target.filename, buffer)
      const tree = await this.inspectEntries()
      const file = tree.files.get(name)
      if (!file || file.folderId !== target.folderId) throw Error('Missing uploaded attachment')
      this.files.set(name, file)
      const confirmed = await this.readFile(name)
      if (!confirmed.equals(buffer)) throw Error('Uploaded attachment verification failed')
      return confirmed
    } catch {
      throw new SyncError('uncertain', `远端附件上传结果未确认：${name}`)
    }
  }

  async createDocument(name, text) {
    const target = await this.resolveUploadTarget(name, 'doc')
    if (!target) return null
    const { folderId, filename } = target
    const headers = await projectRequestHeaders(this.context, this.site)
    try {
      const response = await this.context.request.post(`${this.site}/project/${this.id}/doc`, {
        headers, data: { name: filename, parent_folder_id: folderId }, maxRedirects: 0, timeout: 20000
      })
      const data = await response.json().catch(() => null)
      const id = data?._id || data?.id
      if (!response.ok() || !/^[a-f\d]{24}$/i.test(id || '')) throw Error('Document creation not confirmed')
      this.docs.set(name, id)
      const current = await this.read(name)
      if (current.text === text) return current
      if (current.text !== '' || current.version !== 0) throw new SyncError('conflict', `远端文档已变化：${name}`)
      return await this.write(name, text, current)
    } catch (error) {
      if (error.code === 'conflict') throw error
      throw new SyncError('uncertain', `远端创建或写入结果未确认：${name}`)
    }
  }
  async createFolder(name, parentFolderId = this.rootFolderId) {
    if (!parentFolderId) throw new SyncError('upload_input', '无法确定远端父目录。')
    const headers = await projectRequestHeaders(this.context, this.site)
    const response = await this.context.request.post(`${this.site}/project/${this.id}/folder`, {
      headers,
      data: { name, parent_folder_id: parentFolderId },
      maxRedirects: 0,
      timeout: 20000
    })
    const data = await response.json().catch(() => null)
    const id = data?._id || data?.id
    if (!response.ok() || !/^[a-f\d]{24}$/i.test(id || '')) {
      throw new SyncError('uncertain', `远端创建文件夹失败：${name}`)
    }
    return id
  }
  async uploadFileToFolder(folderId, filename, buffer) {
    if (!folderId) throw new SyncError('upload_input', `远端目标目录无效：${filename}`)
    if (buffer.length > MAX_BINARY_BYTES) throw new SyncError('invalid_file', `文件超过 50 MiB 限制：${filename}`)
    const headers = await projectRequestHeaders(this.context, this.site)
    const response = await this.context.request.post(`${this.site}/project/${this.id}/upload?folder_id=${folderId}`, {
      headers,
      multipart: {
        relativePath: '',
        name: filename,
        qqfile: { name: filename, mimeType: mimeTypeFor(filename), buffer }
      },
      maxRedirects: 0,
      timeout: 60000
    })
    const data = await response.json().catch(() => null)
    if (!response.ok() || data?.success === false) {
      throw new SyncError('uncertain', `远端未确认文件上传结果：${filename}`)
    }
    return data
  }
  async close() { await this.page?.close().catch(() => {}); this.page = null }
}

export async function createProject(context, name) {
  if (!/^[\w-]{1,100}$/.test(name)) throw Error('测试项目名称仅支持字母、数字、横线和下划线。')
  if (!await authenticated(context)) throw new SyncError('login_required', '创建测试项目前需要登录。')
  const page = await context.newPage()
  try {
    await page.goto(`${SITE}/project`, { waitUntil: 'domcontentloaded' })
    const result = await page.evaluate(async name => {
      const csrf = document.querySelector('meta[name="ol-csrfToken"]')?.content
      if (!csrf) return { error: 'no_csrf' }
      const response = await fetch('/project/new', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ _csrf: csrf, projectName: name, template: 'blank' }) })
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return { error: 'create_failed' }
      const data = await response.json()
      return { id: data.project_id }
    }, name)
    if (!/^[a-f\d]{24}$/i.test(result.id || '')) throw new SyncError('create_failed', '远端未返回新项目 ID，请先检查项目列表，避免重复创建。')
    return `${SITE}/project/${result.id}`
  } finally { await page.close() }
}
