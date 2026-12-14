const $ = id => document.getElementById(id)
let language = 'en', latestView
try { if (localStorage.getItem('latex-sync-language') === 'zh') language = 'zh' } catch {}
const tr = (english, chinese) => language === 'zh' ? chinese : english
const staticText = [...document.querySelectorAll('[data-zh]')].map(el => [el, el.firstChild.textContent])
const translatedAttributes = ['placeholder', 'aria-label', 'alt', 'title'].flatMap(attribute => {
  const suffix = attribute === 'aria-label' ? 'aria' : attribute
  return [...document.querySelectorAll(`[data-${suffix}-zh]`)].map(el =>
    [el, attribute, el.getAttribute(attribute), el.getAttribute(`data-${suffix}-zh`)])
})
function applyLanguage() {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en'
  $('language').value = language
  $('language').setAttribute('aria-label', tr('Language', '语言'))
  for (const [el, text] of staticText) {
    if (el.firstChild?.nodeType === Node.TEXT_NODE) el.firstChild.textContent = tr(text, el.dataset.zh)
    else el.prepend(document.createTextNode(tr(text, el.dataset.zh)))
  }
  for (const [el, attribute, english, chinese] of translatedAttributes) el.setAttribute(attribute, tr(english, chinese))
  if (latestView) render(latestView)
}
const messages = {
  '无法识别当前工作区的主机。': 'Could not identify the current workspace host.',
  '请先在 Orca 中选中工作区。': 'Select a workspace in Orca first.',
  '当前远程主机尚未配置 SSH 连接。': 'The current host has no SSH connection configured.',
  '请输入有效的 SSH 主机别名或 user@host（不能以 - 开头，不能包含空格）。': 'Enter a valid SSH host alias or user@host (no spaces or leading -).',
  'SSH 端口必须为 1 到 65535 之间的整数。': 'SSH port must be an integer between 1 and 65535.',
  '当前环境不支持在 Orca 标签页中打开文件。': 'Opening files in an Orca editor tab is not available in this environment.',
  'Orca 未授予打开编辑器标签页的权限，请重新审批加载插件。': 'Orca has not granted permission to open editor tabs. Reload and approve the plugin.',
  '无法在 Orca 新标签页打开该文件（请确认文件所在目录已作为工作区在 Orca 中打开）。': 'Could not open this file in an Orca tab. Make sure its folder is open as an Orca workspace.',
  '请输入有效的站点 URL（例如 https://overleaf.example.edu.cn）。': 'Enter a valid site URL (e.g. https://overleaf.example.edu.cn).',
  '站点 URL 格式无效，请包含 https:// 前缀。': 'Invalid site URL. Include the https:// prefix.',
  '站点 URL 不能包含用户名或密码。': 'The site URL must not contain a username or password.',
  '自定义站点必须使用 https://（仅本机自托管允许 http://localhost 或 http://127.0.0.1）。': 'Custom sites must use https:// (http:// is only allowed for localhost or 127.0.0.1).',
  '内置站点不可删除。': 'Built-in sites cannot be removed.',
  '无效的连接模式。': 'Invalid connection mode.',
  '请选择已保存的远程服务器。': 'Select a saved remote server.',
  '工作区已切换，请等待面板加载后重试。': 'The workspace changed. Wait for the panel to reload.',
  '请输入有效的文件夹名称。': 'Enter a valid folder name.',
  '同名文件或文件夹已存在。': 'A file or folder with this name already exists.',
  '无法新建文件夹，请检查目录权限。': 'Could not create the folder. Check directory permissions.',
  '目录中至少需要一个 .tex 文件。': 'Use an empty folder or one containing at least one .tex file.',
  '请先登录再浏览目录。': 'Sign in before browsing folders.',
  '无法读取此目录，请检查访问权限或选择其他目录。': 'Cannot read this folder. Check permissions or choose another folder.',
  '本地目标目录不是空文件夹。': 'The target local folder is not empty.',
  '远程目标项目不是空文件夹。': 'The target remote project is not empty.',
  '远端已存在同名项目，目标项目不是空文件夹。': 'A remote project with this name already exists.',
  '请选择一个有效的本地文件夹。': 'Choose a valid local folder.',
  '请选择要新建项目的本地目录。': 'Choose an empty local folder for the new project.',
  '请选择要上传的本地目录。': 'Choose a local folder to upload.',
  '本地目录和所选项目没有同路径的可上传文件。': 'No matching project files were found in the folder and project.',
  '目录内容已变化，请重新预览。': 'The folder changed. Preview it again.',
  '本地与远端均已修改，请合并内容后再继续。': 'Both copies changed. Merge them to resume sync.',
  '本地与远端内容不同，且没有共同基线，请先手动对齐。': 'The copies differ and have no shared baseline. Make their contents match to resume.',
  '本地已删除，未删除远端文件。': 'The local file was deleted. The remote file remains.',
  '项目已创建，但导入后的 TeX 路径与本地不一致，同步未启动。请核对远端文件结构。': 'The project was created, but its .tex paths differ from the local folder. Sync is stopped.',
  '项目已创建，但自动同步未启动。请检查网络和目录权限后，对已创建的项目手动绑定。': 'The project was created, but sync did not start. Check the connection and folder permissions.',
  'Upload did not finish. Some files may have been updated. Check the remote project before retrying. Sync is stopped.': '上传未完成，部分文件可能已更新。请先核对远端项目。同步已停止。',
  'Files were uploaded, but sync did not start.': '文件已上传，但同步未启动。',
  'The binding changed. Reopen the rename dialog.': '绑定已更改，请重新打开重命名窗口。',
  'Enter a name of up to 100 characters that is also valid as a folder name.': '请输入不超过 100 个字符且可用作文件夹名称的新名称。',
  'A file or folder already exists at the new path.': '新路径已存在同名文件或文件夹。',
  'Only the project owner can rename it.': '只有项目所有者可以重命名。',
  'Could not rename the local folder. Close applications using it and try again.': '无法重命名本地文件夹。请关闭占用该目录的应用后重试。',
  'The remote rename is unconfirmed. Check the project name online before resuming sync.': '远端重命名结果未确认。请在网页端核对项目名后再恢复同步。',
  'The names were updated, but sync could not restart. Click Start Sync to retry.': '项目和文件夹已改名，但同步未能重启。请点击启动同步重试。',
  'This deletion request is no longer current.': '此删除请求已失效。',
  'The deletion changed or could not be verified. Check both sides and try again.': '无法确认删除状态，请检查两端后重试。',
  'The remote service did not confirm the deletion.': '远端服务未确认删除。',
  'Sign in to view binding history.': '请先登录再查看绑定历史。',
  'Sign in to use binding history.': '请先登录再使用历史绑定。',
  'The project or local folder is unavailable.': '远端项目或本地目录不可用。',
  'Could not switch bindings. The previous binding was restored with sync stopped.': '切换失败，已恢复上一个绑定，同步已停止。',
  'Could not switch bindings. The previous binding was restored.': '切换失败，已恢复上一个绑定。'
}
function localizedMessage(message, fallback = 'The operation could not be completed. Check your connection, sign-in, or file permissions.') {
  if (language === 'zh') return /^[\x00-\x7F]+$/.test(message) ? messages[message] || message : message
  if (message.startsWith('无法连接 ')) return 'Cannot connect to ' + message.split(' ')[1] + '. Check SSH access.'
  if (message.includes('原文件保留在 ')) return 'The original was saved at ' + message.split('原文件保留在 ')[1].split('，')[0] + '. Check the local files before resuming sync.'
  return /[\u3400-\u9fff]/.test(message) ? messages[message] || fallback : message
}
let flow = null, closed = false, busy = false, composing = false, cancelling = false
const inputQueue = []
let sendingInput = false, pollTimer
let activeWorkspace, workspaceRevision = 0
let interactionRevision = 0, statusRequestInFlight = false
const workspaceAware = Boolean(window.orca.host)

const progressActions = {
  'project.bind': ['Pulling project files', '正在拉取项目文件', 'pullDialog', 'pullStatus'],
  'project.uploadPreview': ['Preparing file preview', '正在准备文件预览', 'uploadDialog', 'uploadStatus'],
  'project.upload': ['Transferring project files', '正在传输项目文件', 'uploadDialog', 'uploadStatus'],
  'project.renameBound': ['Renaming the project', '正在重命名项目', 'renameDialog', 'renameStatus'],
  'binding.useHistory': ['Switching binding', '正在切换绑定', 'historyDialog', 'historyStatus'],
  'sync.forcePreview': ['Comparing project files', '正在比较项目文件', 'forceSyncDialog', 'forceSyncStatus'],
  'sync.forceApply': ['Applying forced sync', '正在执行强制同步', 'forceSyncDialog', 'forceSyncStatus'],
  'sync.start': ['Starting sync', '正在启动同步']
}
const progressPhaseLabels = {
  connecting: ['Connecting to remote', '正在连接远端'],
  scanning: ['Scanning files', '正在扫描文件'],
  packaging: ['Packaging project files', '正在打包项目文件'],
  verifying: ['Verifying files', '正在校验文件'],
  uploading: ['Uploading to remote', '正在上传到远端'],
  pulling: ['Pulling remote files', '正在拉取远端文件'],
  starting_sync: ['Starting two-way sync', '正在启动双向同步'],
  reconciling: ['Checking files', '正在校对文件'],
  syncing: ['Syncing changes', '正在同步修改'],
  renaming: ['Renaming project', '正在重命名项目'],
  switching: ['Switching binding', '正在切换绑定']
}
let foregroundProgress, liveOperation = null, operationPollTimer = null, operationPollInFlight = false
let syncInProgress = false, syncProgressData = null, syncPulseTimer

function formatProgressText(progress, fallbackEn, fallbackZh) {
  const phaseLabel = progress?.phase && progressPhaseLabels[progress.phase]
    ? tr(...progressPhaseLabels[progress.phase])
    : tr(fallbackEn, fallbackZh)
  const parts = [phaseLabel]
  if (progress?.determinate && typeof progress.percent === 'number') {
    parts.push(`${Math.max(0, Math.min(100, Math.round(progress.percent)))}%`)
  }
  const count = progress?.total > 0 ? `${Math.min(progress.completed || 0, progress.total)}/${progress.total}` : ''
  const detail = progress?.detail || ''
  if (count && detail) parts.push(`(${count} · ${detail})`)
  else if (count) parts.push(`(${count})`)
  else if (detail) parts.push(`(${detail})`)
  return parts.join(' · ')
}

function drawProgress() {
  const line = $('operationProgress')
  const task = foregroundProgress
  const status = $('syncProgressText')
  const syncText = !task && syncInProgress
    ? formatProgressText(syncProgressData, 'Syncing project files', '正在同步项目文件')
    : ''
  status.hidden = !syncText
  status.textContent = status.title = syncText
  const visible = Boolean(task || syncInProgress || syncPulseTimer)
  const dialog = task?.[2] ? $(task[2]) : null
  const parent = dialog?.open ? dialog : document.body
  if (line.parentElement !== parent) parent.append(line)
  if (visible) {
    const activeData = task ? liveOperation : (syncInProgress ? syncProgressData : null)
    const syncLabel = syncInProgress ? tr('Syncing project files', '正在同步项目文件') : tr('Sync complete', '同步完成')
    line.setAttribute('aria-label', task ? tr(task[0], task[1]) : syncLabel)
    line.setAttribute('aria-valuemin', '0')
    line.setAttribute('aria-valuemax', '100')
    if (!task && !syncInProgress && syncPulseTimer) {
      line.dataset.mode = 'complete'
      line.style.setProperty('--progress', '100%')
      line.setAttribute('aria-valuenow', '100')
      line.setAttribute('aria-valuetext', syncLabel)
    } else if (activeData?.determinate && typeof activeData.percent === 'number') {
      const percent = Math.max(2, Math.min(100, Math.round(activeData.percent)))
      line.dataset.mode = 'determinate'
      line.style.setProperty('--progress', `${percent}%`)
      line.setAttribute('aria-valuenow', String(percent))
      line.setAttribute('aria-valuetext', formatProgressText(activeData, task ? task[0] : 'Syncing project files', task ? task[1] : '正在同步项目文件'))
    } else {
      line.dataset.mode = 'working'
      line.style.removeProperty('--progress')
      line.removeAttribute('aria-valuenow')
      if (syncText) line.setAttribute('aria-valuetext', syncText)
      else line.removeAttribute('aria-valuetext')
    }
    if (task?.[3] && activeData && dialog?.open) {
      const statusEl = $(task[3])
      if (statusEl) statusEl.textContent = formatProgressText(activeData, task[0], task[1])
    }
  } else {
    line.style.removeProperty('--progress')
    line.removeAttribute('aria-valuenow')
    line.removeAttribute('aria-valuetext')
  }
  line.hidden = !visible
}

function stopOperationPolling() {
  clearTimeout(operationPollTimer)
  operationPollTimer = null
  operationPollInFlight = false
}

function startOperationPolling(task, revision) {
  stopOperationPolling()
  const tick = async () => {
    if (closed || foregroundProgress !== task || revision !== workspaceRevision) return
    if (!operationPollInFlight) {
      operationPollInFlight = true
      try {
        const payload = workspaceAware ? { workspaceId: activeWorkspace?.id ?? null, input: null } : undefined
        const result = await window.orca.plugin.request('app.status', payload, { timeoutMs: 12000 })
        if (result?.ok && foregroundProgress === task && revision === workspaceRevision) {
          liveOperation = result.value?.operation || null
          drawProgress()
        }
      } catch { /* Ignore transient progress poll failures while the main request is active. */ }
      finally { operationPollInFlight = false }
    }
    if (!closed && foregroundProgress === task && revision === workspaceRevision) {
      operationPollTimer = setTimeout(tick, 200)
    }
  }
  operationPollTimer = setTimeout(tick, 120)
}

function updateSyncProgress(value, previous) {
  const sync = value.sync
  syncProgressData = sync.running ? (sync.progress || null) : null
  syncInProgress = sync.running && (Boolean(syncProgressData) || Object.values(sync.files || {})
    .some(file => ['pending', 'syncing', 'pulling'].includes(file.state)))
  const sameBinding = previous?.sync.running && sync.running &&
    previous.workspace?.id === value.workspace?.id &&
    previous.binding.projectUrl === value.binding.projectUrl &&
    previous.binding.localDir === value.binding.localDir
  if (!sameBinding || syncInProgress) {
    clearTimeout(syncPulseTimer)
    syncPulseTimer = null
  } else if (Object.entries(sync.files || {}).some(([name, file]) =>
    file.state === 'synced' && file.at && previous.sync.files?.[name] && previous.sync.files[name].at !== file.at
  )) {
    clearTimeout(syncPulseTimer)
    syncPulseTimer = setTimeout(() => {
      syncPulseTimer = null
      drawProgress()
    }, 550)
  }
  drawProgress()
}

async function request(method, input) {
  const revision = workspaceRevision
  const payload = workspaceAware
    ? { workspaceId: activeWorkspace?.id ?? null, input: input ?? null }
    : input
  let result
  const task = method === 'project.upload'
    ? ['Creating project', '正在创建项目', 'uploadDialog', 'uploadStatus']
    : Object.hasOwn(progressActions, method) ? [...progressActions[method]] : null
  if (task) {
    foregroundProgress = task
    liveOperation = null
    drawProgress()
    startOperationPolling(task, revision)
  }
  const timeoutMs = method === 'sync.forcePreview' || method === 'sync.forceApply' ? 300000 : 90000
  try { result = await window.orca.plugin.request(method, payload, { timeoutMs }) }
  catch (e) { throw Error(localizedMessage(e.message)) }
  finally {
    if (task && foregroundProgress === task) {
      stopOperationPolling()
      foregroundProgress = null
      liveOperation = null
      drawProgress()
    }
  }
  if (revision !== workspaceRevision) throw Error(tr('The workspace changed. Wait for the panel to reload.', '工作区已切换，请等待面板重新加载。'))
  if (!result.ok) throw Error(localizedMessage(result.error || ''))
  return result.value
}
function error(message) { $('error').textContent = message; $('error').hidden = false }
function render(value) {
  const previous = latestView
  latestView = value
  if (value.workspace) {
    if (activeWorkspace?.id !== value.workspace.id) {
      $('directory').value = ''
      $('projects').value = ''
      if ($('uploadResult').dataset.reloadNotice !== '1') $('uploadResult').hidden = true
    }
    activeWorkspace = value.workspace
    $('workspaceLocation').textContent = `${activeWorkspace.host === '本机' ? tr('This computer', '本机') : activeWorkspace.host} · ${activeWorkspace.path}`
    $('workspaceBar').hidden = false
    if (activeWorkspace.routing) {
      renderHostSelector(activeWorkspace.routing)
      $('hostSelectorRow').hidden = false
    }
    $('login').disabled = false
  }
  const unconfigured = value.account.phase === 'unconfigured' || Boolean(value.workspace?.unconfigured)
  const authenticated = !unconfigured && value.account.phase === 'authenticated'
  const selected = value.site || 'https://latex.cstcloud.cn'
  if ($('site').dataset.current && $('site').dataset.current !== selected) $('projects').value = ''
  fillSiteOptions(value.customSites, selected)
  $('site').dataset.current = selected
  $('site').disabled = unconfigured
  const cstcloud = selected === 'https://latex.cstcloud.cn'
  const boundUrl = value.binding.projectUrl || ''
  const currentBinding = boundUrl.startsWith(selected + '/')
  const siteName = labelForSite(selected)
  const remoteId = value.workspace?.hostId || ''
  $('account').textContent = unconfigured
    ? tr(`Remote host (${remoteId}) is not configured yet.`, `当前远程主机（${remoteId}）尚未配置 SSH 连接。`)
    : ({
        authenticated: tr(`Signed in · ${value.projects.length} project(s)`, `已登录 · ${value.projects.length} 个项目`),
        signed_out: tr(`Sign in to ${siteName}.`, `请先登录 ${siteName}。`),
        waiting: tr(`Complete sign-in on ${siteName}.`, `请在 ${siteName} 完成登录。`),
        unknown: value.account.message.includes('项目列表')
          ? tr('Could not load projects. Check the connection or sign in again.', value.account.message)
          : tr('Checking sign-in…', value.account.message)
      }[value.account.phase] || tr('Checking sign-in…', '正在检查登录…'))
  $('configureHostAction').hidden = !unconfigured
  $('login').hidden = unconfigured || authenticated
  $('login').textContent = tr(`Sign in to ${siteName}`, cstcloud ? '中国科技云通行证登录' : `登录 ${siteName}`)
  $('logout').hidden = !authenticated
  $('refresh').disabled = !authenticated
  $('refresh').hidden = !authenticated
  $('workspace').hidden = !authenticated
  $('sync').hidden = !authenticated && !value.sync.running
  fillProjects($('projects'), value.projects)
  $('count').textContent = ` (${value.projects.length})`
  $('empty').hidden = value.projects.length !== 0
  const boundProject = currentBinding ? value.projects.find(project => project.url === boundUrl) : null
  const hasBinding = Boolean(boundProject && value.binding.localDir)
  $('bindingPrefix').hidden = !hasBinding
  $('bindingName').textContent = boundProject?.name || tr('No project linked', '尚未绑定项目')
  $('bindingName').hidden = false
  $('renameProject').hidden = $('deleteProject').hidden = !hasBinding
  $('forceSyncActions').hidden = !hasBinding
  $('bindingPath').textContent = currentBinding ? value.binding.localDir : ''
  $('bindingPath').hidden = !$('bindingPath').textContent
  syncProjectTree(hasBinding ? value.binding.localDir : '', value.workspace?.id || '')
  let bindingOrigin = ''
  try { bindingOrigin = boundUrl ? new URL(boundUrl).origin : '' } catch {}
  const bindingSite = bindingOrigin ? labelForSite(bindingOrigin) : tr('CSTCloud', '中国科技云')
  $('message').textContent = value.sync.deletion ? tr('Waiting for a deletion decision', '等待确认删除')
    : value.sync.deletionCheckPaused ? tr('Sync paused · project or folder unavailable', '同步已暂停 · 项目或目录不可访问')
      : value.sync.running ? tr(`Syncing both ways · ${bindingSite}`, `双向同步中 · ${bindingSite}`) : tr('Sync stopped', '未启动同步')
  $('start').disabled = !authenticated || !currentBinding || value.sync.running
  $('stop').disabled = !value.sync.running
  $('bind').disabled = !authenticated || !value.projects.length
  $('files').replaceChildren()
  for (const [name, v] of Object.entries(value.sync.files || {})) {
    const item = document.createElement('li')
    const status = {
      synced: ['In sync', '已同步'], syncing: ['Uploading', '推送中'], pulling: ['Pulling', '正在拉取'],
      pending: ['Waiting for save', '等待保存稳定'], conflict: ['Conflict · Paused', '冲突，已暂停'],
      uncertain: ['Check sync result', '需核对同步结果'], error: ['Sync failed', '同步失败'],
      missing_local: ['Missing locally', '本地缺失'], local_deleted: ['Deleted locally', '本地已删除']
    }[v.state]
    item.textContent = name + ': ' + (status ? tr(...status) : v.state) + (v.message ? ' · ' + localizedMessage(v.message, 'Check this file before resuming sync.') : '')
    $('files').append(item)
  }
  if (!pendingDeletion?.manual) {
    renderDeletion(value.sync.deletion, boundProject?.name || boundUrl, value.binding.localDir)
  }
  updateSyncProgress(value, previous)
}
function labelForSite(origin) {
  if (origin === 'https://latex.cstcloud.cn') return tr('CSTCloud', '中国科技云')
  if (origin === 'https://www.overleaf.com') return 'Overleaf'
  try { return new URL(origin).host } catch { return origin }
}
function fillSiteOptions(customSites, selected) {
  const select = $('site')
  const extras = Array.isArray(customSites) ? customSites : []
  const options = [
    ['https://latex.cstcloud.cn', tr('CSTCloud', '中国科技云')],
    ['https://www.overleaf.com', 'Overleaf'],
    ...extras.map(url => [url, labelForSite(url)]),
    ['__add_site__', tr('+ Add custom site…', '+ 添加自定义站点…')]
  ]
  if (select.options.length !== options.length ||
      options.some(([val, text], idx) => select.options[idx].value !== val || select.options[idx].text !== text)) {
    select.replaceChildren(...options.map(([val, text]) => new Option(text, val)))
  }
  select.value = options.some(([val]) => val === selected) ? selected : 'https://latex.cstcloud.cn'
}
function fillProjects(select, projects) {
  const label = tr('Choose a project', '选择远端项目')
  const options = [['', label], ...projects.map(project => [project.id, project.name])]
  if (select.options.length === options.length &&
      options.every(([id, name], index) => select.options[index].value === id && select.options[index].text === name)) return
  const previous = select.value
  select.replaceChildren(...options.map(([id, name]) => new Option(name, id)))
  if (projects.some(project => project.id === previous)) select.value = previous
}
async function action(fn) {
  if (busy || closed) return
  interactionRevision++
  busy = true; $('error').hidden = true
  const revision = workspaceRevision
  try { await fn() } catch (e) { if (revision === workspaceRevision) error(e.message) } finally {
    busy = false
    if (revision !== workspaceRevision) schedulePoll(0)
  }
}
function clearLogin() {
  flow = null
  inputQueue.length = 0
  $('loginScreen').hidden = true
  $('loginScreen').removeAttribute('src'); $('loginKeyboard').value = ''
  composing = false
  if ($('loginDialog').open) $('loginDialog').close()
}
function showLogin(value) {
  flow = value
  if (value.phase === 'authenticated') { if (value.app) render(value.app); clearLogin(); return }
  $('loginOrigin').textContent = value.origin || ''
  if (value.image) {
    $('loginScreen').src = value.image
    $('loginScreen').hidden = false
    $('loginHint').textContent = ''
  } else if (value.origin === $('site').value) {
    $('loginHint').textContent = tr('Completing sign-in…', '正在完成登录验证…')
  }
}
function sendInput(data) {
  if (!flow || flow.phase !== 'waiting') return
  const previous = inputQueue.at(-1)
  if (data.kind === 'text' && previous?.kind === 'text' && previous.text.length + data.text.length <= 2048) {
    previous.text += data.text
  } else {
    inputQueue.push(data)
  }
  if (!sendingInput) void flushInput(flow.flowId)
}
async function flushInput(id) {
  sendingInput = true
  try {
    while (flow?.flowId === id && inputQueue.length) {
      await request('auth.input', { flowId: id, ...inputQueue.shift() })
    }
  } catch {
    if (flow?.flowId === id) {
      inputQueue.length = 0
      $('loginHint').textContent = tr('Input could not be sent. Check the page and try again.', '输入未送达，请检查页面状态后重试。')
    }
  } finally {
    sendingInput = false
    if (inputQueue.length && flow) void flushInput(flow.flowId)
    else if (flow?.flowId === id) schedulePoll(0)
  }
}
$('login').onclick = () => action(async () => {
  if (cancelling || $('loginDialog').open) return
  $('loginOrigin').textContent = ''
  const siteName = $('site').selectedOptions[0].textContent
  $('loginTitle').textContent = tr('Sign in to ' + siteName, siteName + '登录')
  $('loginHint').textContent = tr('Connecting to ' + siteName + '…', '正在连接 ' + siteName + '…')
  $('loginDialog').showModal()
  try {
    const value = await request('auth.begin')
    if ($('loginDialog').open) {
      showLogin(value)
      schedulePoll(120)
    }
  } catch (e) {
    if ($('loginDialog').open) $('loginHint').textContent = e.message
  }
})
function renderCustomSitesList(sites) {
  const list = $('savedCustomSites')
  list.replaceChildren(...(sites || []).map(url => {
    const item = document.createElement('li')
    const info = document.createElement('div')
    info.className = 'server-info'
    const title = document.createElement('strong')
    title.textContent = labelForSite(url)
    const detail = document.createElement('span')
    detail.className = 'hint directory-path'
    detail.textContent = url
    info.append(title, detail)
    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'compact'
    delBtn.textContent = tr('Remove', '删除')
    delBtn.onclick = () => action(async () => {
      $('customSiteStatus').textContent = tr('Removing site…', '正在删除自定义站点…')
      const app = await request('site.removeCustom', { url })
      render(app)
      renderCustomSitesList(app.customSites || [])
      $('customSiteStatus').textContent = tr('Custom site removed.', '已删除自定义站点。')
    })
    item.append(info, delBtn)
    return item
  }))
}
function openCustomSiteDialog() {
  if (busy) return
  $('customSiteUrl').value = ''
  $('customSiteStatus').textContent = ''
  renderCustomSitesList(latestView?.customSites || [])
  $('customSiteDialog').showModal()
  $('customSiteUrl').focus()
}
$('manageSites').onclick = openCustomSiteDialog
$('cancelCustomSite').onclick = () => $('customSiteDialog').close()
$('customSiteForm').onsubmit = event => {
  event.preventDefault()
  void action(async () => {
    $('saveCustomSite').disabled = true
    $('customSiteStatus').textContent = tr('Adding custom site…', '正在添加并切换站点…')
    try {
      const value = await request('site.addCustom', { url: $('customSiteUrl').value })
      $('projects').value = ''
      $('uploadResult').hidden = true
      render(value)
      $('customSiteDialog').close()
    } catch (e) { $('customSiteStatus').textContent = e.message }
    finally { $('saveCustomSite').disabled = false }
  })
}
$('site').onchange = () => {
  const next = $('site').value
  const previous = $('site').dataset.current || 'https://latex.cstcloud.cn'
  if (next === '__add_site__') {
    $('site').value = previous
    openCustomSiteDialog()
    return
  }
  if (busy || closed) { $('site').value = previous; return }
  $('site').disabled = true
  void action(async () => {
    try {
      const value = await request('site.select', { site: next })
      $('projects').value = ''
      $('uploadResult').hidden = true
      render(value)
    } catch (e) {
      $('site').value = previous
      throw e
    } finally {
      $('site').disabled = false
    }
  })
}
$('refresh').onclick = () => action(async () => render(await request('projects.refresh')))
$('logout').onclick = () => action(async () => { render(await request('auth.logout')); clearLogin() })
function currentProjectId() {
  return latestView?.projects.find(project => project.url === latestView.binding.projectUrl)?.id || ''
}
$('bind').onclick = () => {
  if (busy) return
  $('projects').value = currentProjectId()
  $('directory').value = latestView?.binding.localDir || ''
  $('pullStatus').textContent = ''
  $('pullDialog').showModal()
}
$('cancelPull').onclick = () => $('pullDialog').close()
$('confirmPull').onclick = () => action(async () => {
  const projectId = $('projects').value
  const localDir = $('directory').value
  if (!projectId || !localDir) {
    $('pullStatus').textContent = tr('Choose a project and a local folder.', '请选择远端项目和本地目录。')
    return
  }
  $('pullStatus').textContent = tr('Pulling project files…', '正在拉取项目文件…')
  $('confirmPull').disabled = true
  try {
    render(await request('project.bind', { projectId, localDir, overwrite: true }))
    $('pullDialog').close()
    $('uploadResult').textContent = tr('Pull complete. Two-way sync is running.', '拉取完成，双向同步已启动。')
    $('uploadResult').hidden = false
  } catch (e) { $('pullStatus').textContent = e.message }
  finally { $('confirmPull').disabled = false }
})
$('start').onclick = () => action(async () => render(await request('sync.start')))
$('stop').onclick = () => action(async () => render(await request('sync.stop')))

let switchingHistory = false
function bindingRow(entry) {
  const item = document.createElement('li')
  const button = document.createElement('button')
  const title = document.createElement('strong')
  const detail = document.createElement('span')
  title.textContent = entry.name
  detail.textContent = entry.localDir
  detail.className = 'hint directory-path'
  button.append(title, detail)
  button.disabled = !entry.available || entry.current
  if (button.disabled) {
    const status = document.createElement('span')
    status.className = 'hint'
    status.textContent = entry.current ? tr('Current binding', '当前绑定')
      : entry.reason === 'folder' ? tr('Local folder unavailable', '本地目录不可用') : tr('Remote project unavailable', '远端项目不可用')
    button.append(status)
  }
  button.onclick = () => action(async () => {
    switchingHistory = true
    $('historyEntries').inert = true
    $('closeHistory').disabled = true
    $('historyStatus').textContent = tr('Switching binding…', '正在切换绑定…')
    try {
      render(await request('binding.useHistory', { id: entry.id }))
      $('historyDialog').close()
      $('uploadResult').textContent = tr('Binding switched.', '已切换绑定。')
      $('uploadResult').hidden = false
    } catch (e) { $('historyStatus').textContent = e.message }
    finally {
      switchingHistory = false
      $('historyEntries').inert = false
      $('closeHistory').disabled = false
    }
  })
  item.append(button)
  return item
}
$('history').onclick = () => action(async () => {
  $('historyEntries').replaceChildren()
  $('historyStatus').textContent = tr('Loading binding history…', '正在读取绑定历史…')
  $('historyDialog').showModal()
  try {
    const entries = await request('binding.history', { prune: true, onlyAvailable: true })
    if (!$('historyDialog').open) return
    const visible = (entries || []).filter(entry => entry.available)
    $('historyEntries').replaceChildren(...visible.map(bindingRow))
    $('historyStatus').textContent = visible.length ? '' : tr('No available bindings for this site on this host.', '当前主机上还没有此站点的可用绑定记录。')
  } catch (e) { $('historyStatus').textContent = e.message }
})
$('reloadPanel').onclick = () => {
  const btn = $('reloadPanel')
  btn.disabled = true
  btn.classList.add('spinning')
  try { sessionStorage.setItem('latex-sync-reloaded', '1') } catch {}
  $('uploadResult').textContent = tr('Reloading panel…', '正在重载面板…')
  $('uploadResult').hidden = false
  setTimeout(() => location.reload(), 140)
}
$('closeHistory').onclick = () => $('historyDialog').close()
$('historyDialog').oncancel = event => { if (switchingHistory) event.preventDefault() }

let savingHost = false, editingServerId = ''
function serverTitle(server) {
  const endpoint = server.sshPort ? `${server.sshHost}:${server.sshPort}` : server.sshHost
  return server.label ? `${server.label} (${endpoint})` : endpoint
}
function renderHostSelector(routing) {
  const label = $('hostTarget')
  const isRemoteWs = Boolean(activeWorkspace?.remote)
  const servers = routing.servers || []
  if (!isRemoteWs) {
    label.textContent = tr('This computer', '本机')
    $('configureHost').hidden = true
  } else {
    label.textContent = servers.length
      ? `${tr('Remote', '远程')} · ${serverTitle(servers[0])}`
      : tr('Remote (SSH not configured)', '远程（尚未配置 SSH）')
    $('configureHost').hidden = false
  }
}
function fillHostForm(server) {
  editingServerId = server?.id || ''
  $('hostLabel').value = server?.label || ''
  $('hostSshName').value = server?.sshHost || ''
  $('hostSshPort').value = server?.sshPort ? String(server.sshPort) : ''
}
function renderSavedServers(servers) {
  const list = $('savedServers')
  list.replaceChildren(...servers.map(server => {
    const item = document.createElement('li')
    const info = document.createElement('div')
    info.className = 'server-info'
    const title = document.createElement('strong')
    title.textContent = server.label || server.sshHost
    const detail = document.createElement('span')
    detail.className = 'hint'
    detail.textContent = server.sshPort ? `${server.sshHost} (SSH ${server.sshPort})` : server.sshHost
    info.append(title, detail)
    const actions = document.createElement('div')
    actions.className = 'server-actions'
    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'compact'
    editBtn.textContent = tr('Edit', '编辑')
    editBtn.onclick = () => { fillHostForm(server); $('hostSshName').focus() }
    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'compact'
    delBtn.textContent = tr('Remove', '删除')
    delBtn.onclick = () => action(async () => {
      $('hostStatus').textContent = tr('Removing server…', '正在删除服务器配置…')
      const res = await request('host.remove', { serverId: server.id })
      renderSavedServers(res.servers || [])
      if (editingServerId === server.id) fillHostForm(null)
      $('hostStatus').textContent = tr('Server removed.', '已删除服务器配置。')
      schedulePoll(0)
    })
    actions.append(editBtn, delBtn)
    item.append(info, actions)
    return item
  }))
}
function currentHostPayload() {
  return {
    id: editingServerId || undefined,
    label: $('hostLabel').value.trim() || undefined,
    sshHost: $('hostSshName').value.trim(),
    sshPort: $('hostSshPort').value.trim() ? Number($('hostSshPort').value) : undefined
  }
}
async function openHostDialog() {
  if (busy) return
  const remoteWs = Boolean(activeWorkspace?.hostId && activeWorkspace.hostId !== 'local')
  $('hostIdValue').textContent = remoteWs ? `${tr('Current workspace host ID', '当前远程工作区主机 ID')}: ${activeWorkspace.hostId}` : ''
  $('hostIdValue').hidden = !remoteWs
  fillHostForm(activeWorkspace?.target ? { ...activeWorkspace.target } : null)
  $('hostStatus').textContent = ''
  $('savedServers').replaceChildren()
  $('sshPresetRow').hidden = true
  $('hostDialog').showModal()
  try {
    const cfg = await request('host.list')
    if (!$('hostDialog').open) return
    renderSavedServers(cfg.servers || [])
    const presets = cfg.sshPresets || []
    if (presets.length) {
      $('sshPreset').replaceChildren(
        new Option(tr('Choose from ~/.ssh/config…', '从 ~/.ssh/config 选择…'), ''),
        ...presets.map(alias => new Option(alias, alias))
      )
      $('sshPresetRow').hidden = false
    }
  } catch (e) {
    if ($('hostDialog').open) $('hostStatus').textContent = e.message
  }
  $('hostSshName').focus()
}
$('sshPreset').onchange = () => {
  if (!$('sshPreset').value) return
  $('hostSshName').value = $('sshPreset').value
  if (!$('hostLabel').value) $('hostLabel').value = $('sshPreset').value
}
$('configureHost').onclick = () => void openHostDialog()
$('configureHostAction').onclick = () => void openHostDialog()
$('cancelHost').onclick = () => $('hostDialog').close()
$('hostDialog').oncancel = event => { if (savingHost) event.preventDefault() }
$('testHost').onclick = () => action(async () => {
  savingHost = true
  $('testHost').disabled = $('saveHost').disabled = true
  $('hostStatus').textContent = tr('Testing connection…', '正在测试连接…')
  try {
    const res = await request('host.test', currentHostPayload())
    $('hostStatus').textContent = res.reachable
      ? tr(`SSH connected to ${$('hostSshName').value.trim()}`, res.message)
      : localizedMessage(res.message)
  } catch (e) { $('hostStatus').textContent = e.message }
  finally {
    savingHost = false
    $('testHost').disabled = $('saveHost').disabled = false
  }
})
$('hostForm').onsubmit = event => {
  event.preventDefault()
  void action(async () => {
    savingHost = true
    $('cancelHost').disabled = $('saveHost').disabled = $('testHost').disabled = true
    $('hostStatus').textContent = tr('Saving remote server…', '正在保存远程服务器配置…')
    try {
      await request('host.configure', currentHostPayload())
      $('hostDialog').close()
      $('uploadResult').textContent = tr('Remote server saved. Connecting…', '远程服务器配置已保存，正在连接…')
      $('uploadResult').hidden = false
      schedulePoll(0)
    } catch (e) { $('hostStatus').textContent = e.message }
    finally {
      savingHost = false
      $('cancelHost').disabled = $('saveHost').disabled = $('testHost').disabled = false
    }
  })
}

let loadedTreeKey = '', treeRequestSeq = 0
function folderIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z')
  svg.append(path)
  return svg
}
function fileIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6')
  svg.append(path)
  return svg
}
function buildTreeNodes(entries, storageKey, expanded, depth = 0) {
  const frag = document.createDocumentFragment()
  for (const entry of entries) {
    if (entry.kind === 'dir') {
      const details = document.createElement('details')
      details.className = 'tree-dir'
      const defaultOpen = depth === 0
      details.open = expanded.get(entry.path) ?? defaultOpen
      details.ontoggle = () => {
        if (!details.isConnected) return
        if (details.open === defaultOpen) expanded.delete(entry.path)
        else expanded.set(entry.path, details.open)
        try { localStorage.setItem(storageKey, JSON.stringify([...expanded])) } catch {}
      }
      const summary = document.createElement('summary')
      const name = document.createElement('span')
      name.className = 'tree-file-name'
      name.textContent = entry.name
      summary.append(folderIcon(), name)
      const children = document.createElement('div')
      children.className = 'tree-children'
      children.append(buildTreeNodes(entry.children || [], storageKey, expanded, depth + 1))
      details.append(summary, children)
      frag.append(details)
    } else {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'tree-file'
      btn.title = entry.path
      const name = document.createElement('span')
      name.className = 'tree-file-name'
      name.textContent = entry.name
      btn.append(fileIcon(), name)
      btn.onclick = () => void openProjectFile(entry.path)
      frag.append(btn)
    }
  }
  return frag
}
async function refreshProjectTree(force = false) {
  const dir = latestView?.binding?.localDir || ''
  if (!dir) {
    loadedTreeKey = ''
    $('projectTreeBox').hidden = true
    $('projectTree').replaceChildren()
    return
  }
  const key = `${latestView?.workspace?.id || ''}\n${dir}`
  if (!force && loadedTreeKey === key) return
  loadedTreeKey = key
  const seq = ++treeRequestSeq
  $('projectTreeBox').hidden = false
  try {
    const result = await request('project.files')
    if (seq !== treeRequestSeq) return
    const entries = result?.entries || []
    if (!entries.length) {
      const empty = document.createElement('p')
      empty.className = 'tree-empty'
      empty.textContent = tr('No files in this folder.', '此目录中暂无文件。')
      $('projectTree').replaceChildren(empty)
      return
    }
    const storageKey = 'latex-sync-tree:' + key
    let expanded = new Map()
    try { expanded = new Map(JSON.parse(localStorage.getItem(storageKey) || '[]')) } catch {}
    $('projectTree').replaceChildren(buildTreeNodes(entries, storageKey, expanded))
  } catch {
    if (seq === treeRequestSeq) {
      const empty = document.createElement('p')
      empty.className = 'tree-empty'
      empty.textContent = tr('Could not load project files.', '无法读取项目文件列表。')
      $('projectTree').replaceChildren(empty)
    }
  }
}
function syncProjectTree(localDir, workspaceId) {
  if (!localDir) {
    loadedTreeKey = ''
    $('projectTreeBox').hidden = true
    $('projectTree').replaceChildren()
    return
  }
  const key = `${workspaceId}\n${localDir}`
  if (loadedTreeKey !== key) void refreshProjectTree(false)
}
async function openProjectFile(relativePath) {
  await action(async () => {
    await request('project.openFile', { path: relativePath })
  })
}
$('refreshFiles').onclick = () => void refreshProjectTree(true)
let forceSyncToken
const forceSyncDialog = $('forceSyncDialog')
$('cancelForceSync').onclick = () => forceSyncDialog.close()
forceSyncDialog.oncancel = event => { if (busy) event.preventDefault() }
for (const [id, direction] of [['forcePush', 'push'], ['forcePull', 'pull']]) {
  $(id).onclick = () => action(async () => {
    const value = latestView
    const project = value?.projects.find(item => item.url === value.binding.projectUrl)
    if (!project || ($('projects').value && $('projects').value !== project.id)) {
      throw Error(tr('Select the linked project first.', '请先选中当前已绑定的项目。'))
    }
    forceSyncToken = null
    $('confirmForceSync').disabled = true
    $('forceSyncTitle').textContent = $(id).textContent
    $('forceSyncProject').textContent = `${project.name} · ${value.binding.localDir}`
    $('forceSyncChanges').replaceChildren()
    $('forceSyncStatus').textContent = tr('Comparing project files…', '正在比较项目文件…')
    forceSyncDialog.showModal()
    try {
      const preview = await request('sync.forcePreview', { projectUrl: project.url, direction })
      if (!forceSyncDialog.open) return
      forceSyncToken = preview.token
      const labels = { add: tr('Add', '新增'), replace: tr('Overwrite', '覆盖'), remove: tr('Remove', '删除') }
      $('forceSyncChanges').replaceChildren(...preview.operations.map(({ action, name, kind }) => {
        const item = document.createElement('li')
        item.textContent = `${labels[action]} · ${name}${kind === 'dir' ? '/' : ''}`
        return item
      }))
      $('forceSyncStatus').textContent = !preview.operations.length
        ? tr('The project is already in sync.', '两端项目已一致。')
        : direction === 'push'
          ? tr('The listed changes apply to the remote project. Removed remote items may be permanent.', '下列变更将在远端项目执行。远端删除可能无法恢复。')
          : tr('The listed changes apply to the local folder. Removed items are moved to recovery locations.', '下列变更将在本地执行。删除项会移到可恢复位置。')
      $('confirmForceSync').disabled = !preview.operations.length
    } catch (error) { $('forceSyncStatus').textContent = error.message }
  })
}
$('confirmForceSync').onclick = () => action(async () => {
  if (!forceSyncToken) return
  $('confirmForceSync').disabled = $('cancelForceSync').disabled = true
  const token = forceSyncToken
  forceSyncToken = null
  try {
    const { app, recovery, resumed } = await request('sync.forceApply', { token })
    forceSyncDialog.close()
    render(app)
    void refreshProjectTree(true)
    const result = $('uploadResult')
    result.textContent = resumed ? tr('Forced sync complete.', '强制同步已完成。') : tr('Forced sync complete. Two-way sync could not restart.', '强制同步已完成，双向同步未能恢复。')
    if (recovery.length) result.textContent += ` ${tr('Recovery locations', '恢复位置')} · ${recovery.join(' · ')}`
    result.hidden = false
  } catch (error) { $('forceSyncStatus').textContent = error.message }
  finally { $('cancelForceSync').disabled = false }
})
$('deleteProject').onclick = () => action(async () => {
  if (!latestView?.binding?.projectUrl || !latestView?.binding?.localDir) return
  const result = await request('project.deleteLocal', {
    projectUrl: latestView.binding.projectUrl,
    localDir: latestView.binding.localDir
  })
  loadedTreeKey = ''
  render(result.app)
  renderDeletion(result.deletion, result.deletion.projectName, result.deletion.localDir)
})

let pendingDeletion
const deletionBoxes = () => [...$('deletionFiles').querySelectorAll('input')]
function updateDeletionSelection() {
  $('confirmDeletion').disabled = Boolean(pendingDeletion?.files) && !deletionBoxes().some(box => box.checked)
}
for (const [id, checked] of [['selectDeletionFiles', true], ['clearDeletionFiles', false]]) {
  $(id).onclick = () => {
    for (const box of deletionBoxes()) box.checked = checked
    updateDeletionSelection()
  }
}
function renderDeletion(deletion, projectName, localDir) {
  const dialog = $('deletionDialog')
  if (!deletion) {
    pendingDeletion = null
    $('deletionFiles').replaceChildren()
    if (dialog.open) dialog.close()
    return
  }
  const changed = pendingDeletion?.id !== deletion.id
  if (changed) $('deletionStatus').textContent = ''
  pendingDeletion = deletion
  $('deletionFileOptions').hidden = !deletion.files
  if (changed) $('deletionFiles').replaceChildren(...(deletion.files || []).map(file => {
    const item = document.createElement('li')
    const label = document.createElement('label')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.value = file
    box.onchange = updateDeletionSelection
    label.append(file, box)
    item.append(label)
    return item
  }))
  updateDeletionSelection()
  const localMissing = deletion.side === 'local'
  $('deletionTarget').textContent = deletion.relative ? `${projectName} / ${deletion.relative}` : `${projectName} · ${localDir}`
  $('deletionQuestion').textContent = deletion.manual
    ? tr(`The local folder was moved to a recoverable location (${deletion.recoveryPath}). Move the remote project “${projectName}” to Trash as well?`, `本地目录已移至可恢复位置（${deletion.recoveryPath}）。是否也将远端项目「${projectName}」移入回收站？`)
    : deletion.files
      ? tr('Select the missing files to permanently delete from the remote project.', '请选择要从远端项目永久删除的文件。')
    : localMissing
      ? deletion.relative
        ? tr('The local folder disappeared. Permanently remove the matching folder and its contents from the remote project?', '本地文件夹已消失。是否永久删除远端项目中的同一文件夹及其内容？')
        : tr('The local project folder disappeared. Move the remote project to Trash?', '本地项目文件夹已消失。是否将远端项目移入回收站？')
      : deletion.relative
        ? tr('The remote folder was removed. Move the matching local folder to a recoverable location?', '远端文件夹已删除。是否将对应的本地文件夹移至可恢复位置？')
        : tr('The remote project is in Trash. Move the local project folder to a recoverable location?', '远端项目已在回收站。是否将本地项目文件夹移至可恢复位置？')
  $('confirmDeletion').textContent = localMissing
    ? deletion.relative ? tr('Delete remote folder', '删除远端文件夹') : tr('Move project to Trash', '将项目移入回收站')
    : tr('Move local folder', '移走本地文件夹')
  if (deletion.files) $('confirmDeletion').textContent = tr('Delete selected remote files', '删除选中的远端文件')
  if (!dialog.open) dialog.showModal()
}
function resolveDeletion(decision) {
  return action(async () => {
    if (!pendingDeletion) return
    const current = pendingDeletion
    $('keepDeletion').disabled = $('confirmDeletion').disabled = true
    try {
      const method = current.manual ? 'project.resolveManualDeletion' : 'sync.resolveDeletion'
      const input = { id: current.id, decision }
      if (current.files) input.files = deletionBoxes().filter(box => box.checked).map(box => box.value)
      const { app, recoveryPath, removed, files: deletedFiles, failed } = await request(method, input)
      pendingDeletion = null
      if ($('deletionDialog').open) $('deletionDialog').close()
      render(app)
      $('uploadResult').textContent = current.manual
        ? removed
          ? tr(`Local folder moved to ${recoveryPath} and remote project moved to Trash.`, `本地目录已移至 ${recoveryPath}，远端项目已移入回收站。`)
          : tr(`Local folder moved to ${recoveryPath}. The remote project was kept.`, `本地目录已移至 ${recoveryPath}，远端项目已保留。`)
        : recoveryPath
          ? tr(`Local folder moved to ${recoveryPath}`, `本地文件夹已移到 ${recoveryPath}`)
          : removed ? tr('Deletion applied to the other side.', '已将删除同步到另一端。') : tr('The other copy was kept.', '已保留另一端。')
      $('uploadResult').hidden = false
      if (current.files) {
        $('deletionFiles').replaceChildren()
        $('uploadResult').textContent = decision === 'keep'
          ? tr('All remote files were kept.', '已保留所有远端文件。')
          : tr(`Deleted ${deletedFiles.length} remote files.`, `已删除 ${deletedFiles.length} 个远端文件。`)
        if (failed?.length) $('uploadResult').textContent += tr(` Could not confirm deletion of ${failed.join(', ')}.`, ` 未能确认删除：${failed.join('、')}。`)
      }
    } catch (error) { $('deletionStatus').textContent = error.message }
    finally { $('keepDeletion').disabled = false; updateDeletionSelection() }
  })
}
$('keepDeletion').onclick = () => resolveDeletion('keep')
$('confirmDeletion').onclick = () => resolveDeletion('remove')
$('deletionDialog').oncancel = event => { event.preventDefault(); if (!$('keepDeletion').disabled) void resolveDeletion('keep') }

let renameTarget, renaming = false
function showRenameTarget() {
  const root = renameTarget.localDir.replace(/[\\/]+$/, '')
  const parentEnd = Math.max(root.lastIndexOf('/'), root.lastIndexOf('\\'))
  const name = $('renameName').value.trim()
  $('renameTo').textContent = name ? root.slice(0, parentEnd + 1) + name : ''
}
$('renameProject').onclick = () => {
  if (busy || !latestView) return
  const { localDir, projectUrl } = latestView.binding
  const project = latestView.projects.find(item => item.url === projectUrl)
  if (!project || !localDir) return
  renameTarget = { localDir, projectUrl }
  $('renameName').value = project.name
  $('renameFrom').textContent = localDir + ' →'
  showRenameTarget()
  $('renameStatus').textContent = ''
  $('renameDialog').showModal()
  $('renameName').select()
}
$('renameName').oninput = showRenameTarget
$('cancelRename').onclick = () => $('renameDialog').close()
$('renameDialog').oncancel = event => { if (renaming) event.preventDefault() }
$('renameForm').onsubmit = event => {
  event.preventDefault()
  void action(async () => {
    if (!renameTarget) return
    renaming = true
    $('cancelRename').disabled = $('confirmRename').disabled = $('renameName').disabled = true
    $('renameStatus').textContent = tr('Renaming the project and folder…', '正在重命名项目和文件夹…')
    try {
      const { app, warning } = await request('project.renameBound', { ...renameTarget, name: $('renameName').value })
      render(app)
      $('renameDialog').close()
      $('uploadResult').textContent = warning ? localizedMessage(warning) : tr('Project and folder renamed.', '项目和文件夹已重命名。')
      $('uploadResult').hidden = false
    } catch (e) { $('renameStatus').textContent = e.message }
    finally {
      renaming = false
      $('cancelRename').disabled = $('confirmRename').disabled = $('renameName').disabled = false
    }
  })
}

let directoryRequest = 0
let directorySelection, directoryField
function directoryButton(label, directory) {
  const button = document.createElement('button')
  button.textContent = label
  button.onclick = () => void browseDirectory(directory)
  return button
}
async function browseDirectory(directory, fallback = false) {
  const revision = ++directoryRequest
  $('chooseDirectory').disabled = $('newFolder').disabled = true
  $('directoryStatus').textContent = tr('Loading folders…', '正在读取目录…')
  $('directoryEntries').setAttribute('inert', '')
  try {
    const value = await request('directories.list', directory === undefined ? {} : { directory })
    if (revision !== directoryRequest || !$('directoryDialog').open) return
    directorySelection = value.directory
    $('directoryPath').textContent = value.directory
    $('directoryPathInput').value = value.directory
    $('directoryPlaces').replaceChildren(...[
      ...(value.parent ? [directoryButton(tr('Up one level', '上一级'), value.parent)] : []),
      ...value.places.map(place => directoryButton(place.name === '主目录' ? tr('Home folder', '主目录') : place.name, place.path))
    ])
    $('directoryEntries').replaceChildren(...value.children.map(entry => {
      const item = document.createElement('li')
      item.append(directoryButton(entry.name, entry.path))
      return item
    }))
    $('directoryStatus').textContent = value.children.length ? '' : tr('No subfolders.', '此目录没有子目录。')
  } catch (e) {
    if (revision !== directoryRequest || !$('directoryDialog').open) return
    if (fallback) return browseDirectory()
    $('directoryStatus').textContent = e.message
  } finally {
    if (revision === directoryRequest && $('directoryDialog').open) {
      $('directoryEntries').removeAttribute('inert')
      $('chooseDirectory').disabled = $('newFolder').disabled = !directorySelection
    }
  }
}
function openDirectoryPicker(field) {
  directoryField = field
  directorySelection = undefined
  $('directoryPath').textContent = ''
  $('directoryPathInput').value = field.value || activeWorkspace?.path || ''
  $('directoryPlaces').replaceChildren()
  $('directoryEntries').replaceChildren()
  $('newFolderForm').hidden = true
  $('newFolderForm').reset()
  $('directoryDialog').showModal()
  const current = field.value || activeWorkspace?.path
  void browseDirectory(current || undefined, Boolean(current))
}
$('directoryJumpForm').onsubmit = event => {
  event.preventDefault()
  const raw = $('directoryPathInput').value.trim()
  if (!raw) return
  void browseDirectory(raw, false)
}
$('browseDirectory').onclick = () => openDirectoryPicker($('directory'))
$('browseUpload').onclick = () => openDirectoryPicker($('uploadDirectory'))
$('closeDirectory').onclick = () => $('directoryDialog').close()
$('chooseDirectory').onclick = () => {
  if (!directorySelection || !directoryField) return
  directoryField.value = directorySelection
  if (directoryField === $('uploadDirectory') && !$('uploadName').value) {
    $('uploadName').value = directorySelection.split(/[\\/]/).filter(Boolean).at(-1) || ''
  }
  $('directoryDialog').close()
}
$('newFolder').onclick = () => {
  $('newFolderForm').hidden = !$('newFolderForm').hidden
  if (!$('newFolderForm').hidden) $('newFolderName').focus()
}
$('newFolderForm').onsubmit = event => {
  event.preventDefault()
  void action(async () => {
    const name = $('newFolderName').value
    if (!directorySelection || !name) return
    const revision = directoryRequest
    const parent = directorySelection
    $('newFolderForm').inert = true
    try {
      const value = await request('directories.create', { directory: parent, name })
      if (revision !== directoryRequest || !$('directoryDialog').open) return
      $('newFolderForm').reset()
      $('newFolderForm').hidden = true
      await browseDirectory(value.directory)
    } catch (e) {
      if (revision === directoryRequest && $('directoryDialog').open) $('directoryStatus').textContent = e.message
    } finally { $('newFolderForm').inert = false }
  })
}

let uploadPreview, uploading = false
function reviewState(preview) {
  uploadPreview = preview
  const isReview = Boolean(preview)
  $('uploadName').disabled = $('uploadDirectory').disabled = $('browseUpload').disabled = isReview
  $('uploadPath').hidden = $('editUpload').hidden = !isReview
  $('uploadFiles').replaceChildren()
  $('uploadStatus').textContent = ''
  $('confirmUpload').disabled = false
  $('confirmUpload').textContent = !isReview ? tr('Review', '预览') : tr('Create project', '创建项目')
}
function openUploadDialog() {
  if (busy) return
  $('uploadTitle').textContent = tr('New project', '新建项目')
  $('uploadName').value = ''
  $('uploadDirectory').value = ''
  reviewState(null)
  $('uploadDialog').showModal()
}
$('newProject').onclick = () => openUploadDialog()
$('closeUpload').onclick = () => $('uploadDialog').close()
$('editUpload').onclick = () => reviewState(null)
$('uploadDialog').oncancel = event => { if (uploading) event.preventDefault() }
$('confirmUpload').onclick = () => action(async () => {
  if (!uploadPreview) {
    const name = $('uploadName').value.trim()
    const localDir = $('uploadDirectory').value
    if (!localDir || !name) {
      $('uploadStatus').textContent = tr('Enter a project name and choose a local folder.', '请输入项目名称并选择本地目录。')
      return
    }
    $('uploadStatus').textContent = tr('Preparing preview…', '正在准备预览…')
    try {
      const preview = await request('project.uploadPreview', { localDir, name, allowEmpty: true })
      if (!$('uploadDialog').open) return
      reviewState({ ...preview, requestedName: name })
      $('uploadPath').textContent = `${preview.root} → ${name}`
      $('uploadStatus').textContent = preview.starter
        ? tr('Create a blank project with a starter main.tex.', '创建包含 main.tex 模板的空白项目。')
        : tr('Upload the listed files and start two-way sync.', '上传下列文件并启动双向同步。')
      $('uploadFiles').replaceChildren(...preview.files.map(file => {
        const item = document.createElement('li')
        item.textContent = file
        return item
      }))
    } catch (e) { $('uploadStatus').textContent = e.message }
    return
  }
  uploading = true
  $('confirmUpload').disabled = $('closeUpload').disabled = $('editUpload').disabled = true
  $('uploadStatus').textContent = tr('Creating project and starting sync…', '正在创建项目并启动同步…')
  try {
    const { app, project, warning } = await request('project.upload', { token: uploadPreview.token, name: uploadPreview.requestedName })
    render(app)
    $('uploadDialog').close()
    $('uploadResult').textContent = warning
      ? `${project.name}: ${localizedMessage(warning)}`
      : tr(`Created “${project.name}”. Two-way sync is running.`, `已创建「${project.name}」，双向同步已启动。`)
    $('uploadResult').hidden = false
  } catch (e) { $('uploadStatus').textContent = e.message }
  finally {
    uploading = false
    $('closeUpload').disabled = $('editUpload').disabled = false
  }
})
async function cancelLogin() {
  if (cancelling || !$('loginDialog').open) return
  cancelling = true
  clearLogin()
  // Enqueue cancellation immediately so it follows any pending begin or poll.
  try { render(await request('auth.cancel')) }
  catch (e) { error(e.message) }
  finally { cancelling = false }
}
$('cancelLogin').onclick = cancelLogin
$('loginDialog').oncancel = event => { event.preventDefault(); void cancelLogin() }
$('loginScreen').onclick = event => {
  if (!flow) return
  const rect = $('loginScreen').getBoundingClientRect()
  sendInput({ kind: 'click', x: Math.max(0, Math.min(flow.viewport.width - 1, (event.clientX - rect.left) * flow.viewport.width / rect.width)), y: Math.max(0, Math.min(flow.viewport.height - 1, (event.clientY - rect.top) * flow.viewport.height / rect.height)) })
  $('loginKeyboard').focus({ preventScroll: true })
}
$('loginScreen').addEventListener('wheel', event => { event.preventDefault(); sendInput({ kind: 'scroll', deltaY: event.deltaY }) }, { passive: false })
const flushText = () => { const text = $('loginKeyboard').value; $('loginKeyboard').value = ''; if (text) sendInput({ kind: 'text', text }) }
$('loginKeyboard').oncompositionstart = () => { composing = true }
$('loginKeyboard').oncompositionend = () => { composing = false; flushText() }
$('loginKeyboard').oninput = event => { if (!composing && !event.isComposing) flushText() }
$('loginKeyboard').onkeydown = event => {
  if (composing || event.isComposing) return
  let key = event.key
  if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'a') key = 'Control+A'
  else if (key === 'Tab' && event.shiftKey) key = 'Shift+Tab'
  if (['Enter','Tab','Shift+Tab','Backspace','Delete','Escape','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','Control+A'].includes(key)) { event.preventDefault(); sendInput({ kind: 'key', key }) }
}
const poll = async () => {
  if (closed) return
  if (!busy && !cancelling && document.visibilityState !== 'hidden') {
    if (flow && !sendingInput) {
      const id = flow.flowId
      await action(async () => {
        try {
          const value = await request('auth.poll', { flowId: id })
          if (flow?.flowId === id) showLogin(value)
        } catch (e) {
          if (flow?.flowId === id) $('loginHint').textContent = e.message
        }
      })
    } else if (!$('loginDialog').open) await refreshWorkspace()
  }
  if (!closed) schedulePoll(flow ? 120 : 2500)
}
function schedulePoll(delay) {
  clearTimeout(pollTimer)
  if (!closed) pollTimer = setTimeout(poll, delay)
}
function resetWorkspace() {
  workspaceRevision++
  treeRequestSeq++
  activeWorkspace = null
  latestView = null
  stopOperationPolling()
  foregroundProgress = null
  liveOperation = null
  syncInProgress = false
  syncProgressData = null
  clearTimeout(syncPulseTimer)
  syncPulseTimer = null
  drawProgress()
  clearLogin()
  $('directoryDialog').close()
  $('pullDialog').close()
  $('uploadDialog').close()
  forceSyncDialog.close()
  forceSyncToken = null
  $('renameDialog').close()
  $('historyDialog').close()
  $('deletionDialog').close()
  $('hostDialog').close()
  $('customSiteDialog').close()
  loadedTreeKey = ''
  $('projectTreeBox').hidden = true
  $('projectTree').replaceChildren()
  pendingDeletion = null
  renameTarget = undefined
  directorySelection = directoryField = uploadPreview = undefined
  $('directory').value = ''
  $('projects').replaceChildren()
  $('workspace').hidden = $('sync').hidden = $('logout').hidden = $('refresh').hidden = $('uploadResult').hidden = true
  $('site').disabled = $('login').disabled = true
  $('workspaceBar').hidden = $('hostSelectorRow').hidden = $('configureHostAction').hidden = true
  $('account').textContent = tr('Connecting to the current workspace…', '正在连接当前工作区…')
}
async function refreshWorkspace() {
  if (statusRequestInFlight) return
  statusRequestInFlight = true
  const revision = workspaceRevision
  const interaction = interactionRevision
  try {
    const status = await request('app.status')
    if (interaction === interactionRevision) {
      $('error').hidden = true
      render(status)
    }
  }
  catch (e) {
    if (revision !== workspaceRevision || interaction !== interactionRevision) return
    if (workspaceAware) resetWorkspace()
    error(e.message)
  } finally { statusRequestInFlight = false }
}
if (workspaceAware) {
  $('login').disabled = true
  window.orca.on?.('workspace.changed', ({ context }) => {
    if (activeWorkspace && activeWorkspace.id === context?.workspaceId) return
    resetWorkspace()
    schedulePoll(0)
  })
}
window.addEventListener('pagehide', () => {
  closed = true
  clearTimeout(pollTimer)
  stopOperationPolling()
  clearTimeout(syncPulseTimer)
  clearLogin()
})
window.addEventListener('pageshow', event => {
  if (!event.persisted) return
  closed = false
  schedulePoll(0)
})
$('language').onchange = () => {
  language = $('language').value
  try { localStorage.setItem('latex-sync-language', language) } catch {}
  applyLanguage()
}
applyLanguage()
try {
  if (sessionStorage.getItem('latex-sync-reloaded') === '1') {
    sessionStorage.removeItem('latex-sync-reloaded')
    $('uploadResult').textContent = tr('Panel reloaded.', '面板已重载。')
    $('uploadResult').dataset.reloadNotice = '1'
    $('uploadResult').hidden = false
    setTimeout(() => {
      if ($('uploadResult').dataset.reloadNotice === '1') {
        delete $('uploadResult').dataset.reloadNotice
        $('uploadResult').hidden = true
      }
    }, 2500)
  }
} catch {}
void refreshWorkspace().then(poll)
