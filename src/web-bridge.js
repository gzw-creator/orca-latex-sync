// Loaded only by the standalone Web entry; the Orca panel keeps its native bridge.
const fragment = new URLSearchParams(location.hash.slice(1))
if (fragment.has('token')) {
  sessionStorage.setItem('latex-sync-token', fragment.get('token'))
  history.replaceState(null, '', location.pathname)
}
window.orca = { plugin: { async request(method, input) {
  const response = await fetch('/api/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sync-Token': sessionStorage.getItem('latex-sync-token') || '' },
    body: JSON.stringify({ method, input })
  })
  if (!response.ok) throw Error(response.status === 401 ? '请使用服务启动时提供的完整访问链接。' : 'Web 服务请求失败，请检查服务状态。')
  return response.json()
} } }
