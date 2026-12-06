import { SITE, authenticated, projectId } from './session.mjs'

export function normalizeProjects(data, site = SITE) {
  if (!data || !Array.isArray(data.projects)) throw Error('站点未返回可识别的项目列表，请重试或检查接口。')
  const found = new Map()
  for (const project of data.projects) {
    const id = project._id || project.id
    if (!/^[a-f\d]{24}$/i.test(id || '') || typeof project.name !== 'string') throw Error('项目列表格式与当前站点不兼容。')
    found.set(id, { id, name: project.name, url: site + '/project/' + id, accessLevel: typeof project.accessLevel === 'string' ? project.accessLevel : 'unknown' })
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export async function listProjects(context, site = SITE) {
  if (!await authenticated(context, site)) throw Object.assign(Error('登录已失效，请重新登录。'), { code: 'login_required' })
  const response = await context.request.get(site + '/user/projects', { maxRedirects: 0, timeout: 15000 })
  if ([301, 302, 303, 307, 308, 401, 403].includes(response.status())) throw Object.assign(Error('登录已失效，请重新登录。'), { code: 'login_required' })
  if (response.status() !== 200 || !(response.headers()['content-type'] || '').includes('application/json')) throw Error('项目列表接口暂不可用；不会把登录页当作空列表。')
  // This user-facing Overleaf endpoint returns all non-trashed projects accessible to the account.
  // Its native response has no pagination cursor; do not invent a single-page limit.
  return normalizeProjects(await response.json(), site)
}

export async function projectRequestHeaders(context, site) {
  const page = await context.request.get(site + '/project', { maxRedirects: 0, timeout: 15000 })
  const html = await page.text()
  const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].find(([tag]) => /\bname=["']ol-csrfToken["']/i.test(tag))?.[0]
  const csrf = meta?.match(/\bcontent=["']([^"']+)["']/i)?.[1]
  if (!page.ok() || !csrf) throw Object.assign(Error('Sign in again before changing this project.'), { code: 'rename_rejected' })
  return { 'x-csrf-token': csrf, origin: site, referer: site + '/project' }
}

export async function renameProject(context, url, name) {
  const id = projectId(url)
  const site = new URL(url).origin
  const headers = await projectRequestHeaders(context, site)
  const uncertain = () => Object.assign(Error('The remote rename could not be confirmed.'), { code: 'rename_uncertain' })
  let response
  try {
    response = await context.request.post(`${site}/project/${id}/rename`, {
      headers,
      data: { newProjectName: name }, maxRedirects: 0, timeout: 20000
    })
  } catch { throw uncertain() }
  const status = response.status()
  if (status === 200 || status === 204) return
  if (status >= 300 && status < 500) {
    throw Object.assign(Error(status === 403 ? 'Only the project owner can rename it.' : 'The remote service rejected the new name.'), { code: 'rename_rejected' })
  }
  throw uncertain()
}

export async function projectStatus(context, site, id) {
  const active = await context.request.get(site + '/user/projects', { maxRedirects: 0, timeout: 8000 })
  if (!active.ok()) return { status: 'unknown', name: null }
  const projects = normalizeProjects(await active.json(), site)
  const found = projects.find(project => project.id === id)
  if (found) return { status: 'active', name: found.name }
  const headers = await projectRequestHeaders(context, site)
  let lastId
  const seen = new Set()
  for (;;) {
    const response = await context.request.post(site + '/api/project', {
      headers, data: { filters: { trashed: true }, page: { size: 50, ...(lastId ? { lastId } : {}) } },
      maxRedirects: 0, timeout: 8000
    })
    if (!response.ok()) return { status: 'unknown', name: null }
    const data = await response.json()
    if (!Array.isArray(data.projects) || !Number.isSafeInteger(data.totalSize)) return { status: 'unknown', name: null }
    if (data.projects.some(project => (project.id || project._id) === id && project.trashed === true)) return { status: 'trashed', name: null }
    lastId = data.projects.at(-1)?.id || data.projects.at(-1)?._id
    if (!/^[a-f\d]{24}$/i.test(lastId || '') || seen.has(lastId) || (seen.size + 1) * 50 >= data.totalSize) return { status: 'unknown', name: null }
    seen.add(lastId)
  }
}

export async function projectLifecycle(context, site, id) {
  return (await projectStatus(context, site, id)).status
}
