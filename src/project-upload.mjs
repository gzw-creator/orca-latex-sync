import path from 'node:path'
import { lstat, open, readdir } from 'node:fs/promises'
import { zipSync } from 'fflate'
import { SITE, authenticated } from './session.mjs'
import { SyncError } from './remote.mjs'

const maxBytes = 50_000_000
const maxFiles = 180
const starterDocument = Buffer.from('\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n')

export async function planUpload(directory, { allowEmpty = false, onProgress, fs } = {}) {
  const paths = fs?.isRemote ? fs : path
  if (typeof directory !== 'string' || !paths.isAbsolute(directory) || directory.length > 4096) {
    throw new SyncError('upload_input', '请选择要上传的本地目录。')
  }
  const root = paths.resolve(directory)
  const files = []
  let bytes = 0
  onProgress?.({ phase: 'scanning', completed: 0, total: 0, detail: null })
  const include = name => !name.startsWith('.') && !/^(node_modules|Thumbs\.db|desktop\.ini)$/i.test(name)
  const isSource = name => !/\.(aux|log|fls|fdb_latexmk|synctex(?:\.gz)?|toc|lof|lot|out|blg)$/i.test(name)
  const add = (name, size, mtime) => {
    if (name.includes('\\')) throw new SyncError('upload_input', '文件名含有不支持的反斜杠。')
    bytes += size
    if (bytes > maxBytes || files.length >= maxFiles) throw new SyncError('upload_input', '一次最多上传 180 个文件，文件总大小不得超过 50 MB。')
    files.push({ name, size, mtime })
    onProgress?.({ phase: 'scanning', completed: files.length, total: 0, detail: name })
  }
  const visit = async (absolute, prefix = '') => {
    for (const entry of await readdir(absolute, { withFileTypes: true })) {
      if (!include(entry.name)) continue
      const source = path.join(absolute, entry.name)
      const name = prefix + entry.name
      if (entry.isDirectory()) await visit(source, name + '/')
      else if (entry.isFile() && isSource(name)) {
        const info = await lstat(source)
        if (!info.isFile()) throw new SyncError('upload_changed', '目录内容已变化，请重新预览。')
        add(name, info.size, info.mtimeMs)
      }
    }
  }
  if (fs?.isRemote) {
    if (!(await fs.lstat(root)).isDirectory) throw new SyncError('upload_input', '请选择一个实际目录。')
    const { entries } = await fs.listTree(root, Infinity)
    const visitRemote = entries => {
      for (const entry of entries) {
        if (!include(entry.name)) continue
        if (entry.kind === 'dir') visitRemote(entry.children)
        else if (isSource(entry.name)) add(entry.path, entry.size)
      }
    }
    visitRemote(entries)
  } else {
    if (!(await lstat(root)).isDirectory()) throw new SyncError('upload_input', '请选择一个实际目录。')
    await visit(root)
  }
  const starter = allowEmpty && files.length === 0
  if (!starter && !files.some(file => /\.tex$/i.test(file.name))) throw new SyncError('upload_input', '目录中至少需要一个 .tex 文件。')
  files.sort((a, b) => a.name.localeCompare(b.name))
  return { root, files, bytes, starter }
}

export async function buildProjectZip(plan, { onProgress, fs } = {}) {
  const current = await planUpload(plan.root, { allowEmpty: plan.starter, fs })
  if (current.starter !== plan.starter || JSON.stringify(current.files) !== JSON.stringify(plan.files)) throw new SyncError('upload_changed', '目录内容已变化，请重新预览。')
  const entries = Object.create(null)
  const total = plan.starter ? 1 : plan.files.length
  let completed = 0
  if (plan.starter) {
    entries['main.tex'] = starterDocument
    completed = 1
    onProgress?.({ phase: 'packaging', completed, total, detail: 'main.tex' })
  }
  for (const file of plan.files) {
    onProgress?.({ phase: 'packaging', completed, total, detail: file.name })
    if (fs?.isRemote) {
      const { buffer } = await fs.readBinary(plan.root, file.name)
      if (buffer.length !== file.size) throw new SyncError('upload_changed', '目录内容已变化，请重新预览。')
      entries[file.name] = buffer
      completed++
      continue
    }
    const source = path.join(plan.root, file.name)
    const handle = await open(source, 'r')
    try {
      const info = await handle.stat()
      const onDisk = await lstat(source)
      if (!onDisk.isFile() || !info.isFile() || info.size !== file.size || info.mtimeMs !== file.mtime || info.ino !== onDisk.ino || info.dev !== onDisk.dev) {
        throw new SyncError('upload_changed', '目录内容已变化，请重新预览。')
      }
      const data = await handle.readFile()
      if (data.length !== file.size || (await handle.stat()).mtimeMs !== file.mtime) throw new SyncError('upload_changed', '目录内容已变化，请重新预览。')
      entries[file.name] = data
      completed++
      onProgress?.({ phase: 'packaging', completed, total, detail: file.name })
    } finally {
      await handle.close()
    }
  }
  onProgress?.({ phase: 'compressing', completed: total, total, detail: null })
  const zip = Buffer.from(zipSync(entries))
  if (zip.length > maxBytes) throw new SyncError('upload_input', 'ZIP 超过 50 MB。')
  return zip
}

export async function importProject(context, name, zip, site = SITE, { onProgress } = {}) {
  onProgress?.({ phase: 'authenticating' })
  if (!await authenticated(context, site)) throw new SyncError('upload_login', '登录已失效，请重新登录。')
  const page = await context.request.get(site + '/project', { maxRedirects: 0, timeout: 15000 })
  const html = await page.text()
  const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].find(([tag]) => /\bname=["']ol-csrfToken["']/i.test(tag))?.[0]
  const csrf = meta?.match(/\bcontent=["']([^"']+)["']/i)?.[1]
  if (!page.ok() || !csrf) throw new SyncError('upload_login', '无法读取站点上传凭据，请重新登录。')

  let response, data
  try {
    onProgress?.({ phase: 'uploading', bytes: zip.length })
    response = await context.request.post(site + '/project/new/upload', {
      headers: { 'x-csrf-token': csrf, origin: site, referer: site + '/project' },
      multipart: { name, qqfile: { name: name + '.zip', mimeType: 'application/zip', buffer: zip } },
      maxRedirects: 0,
      timeout: 60000
    })
    data = await response.json().catch(() => null)
  } catch {
    throw new SyncError('upload_uncertain', '上传结果未确认，请先刷新项目列表核对，再决定是否重试。')
  }
  if (response.ok() && data?.success !== false && /^[a-f\d]{24}$/i.test(data?.project_id || '')) {
    onProgress?.({ phase: 'uploaded', bytes: zip.length })
    return { id: data.project_id, name, url: site + '/project/' + data.project_id, accessLevel: 'owner' }
  }
  if (response.status() >= 400 && response.status() < 500) throw new SyncError('upload_rejected', '站点拒绝了项目导入，请检查登录状态、项目名称和 ZIP 限制。')
  throw new SyncError('upload_uncertain', '上传结果未确认，请先刷新项目列表核对，再决定是否重试。')
}
