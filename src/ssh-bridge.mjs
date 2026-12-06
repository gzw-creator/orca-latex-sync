import path from 'node:path'
import { homedir } from 'node:os'
import { access, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const SYSTEM_TOKEN_FILE = '/var/lib/cstcloud-latex-sync-service/cstcloud-latex-sync/web-token'

export function parseBridgePort(raw) {
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw Error('Invalid latex-sync service port (expected 1024-65535)')
  }
  return port
}

export async function resolveTokenFile(env = process.env) {
  if (env.LATEX_SYNC_TOKEN_FILE) return env.LATEX_SYNC_TOKEN_FILE
  if (env.XDG_STATE_HOME) {
    return path.join(env.XDG_STATE_HOME, 'cstcloud-latex-sync', 'web-token')
  }
  try {
    await access(SYSTEM_TOKEN_FILE)
    return SYSTEM_TOKEN_FILE
  } catch {
    return path.join(homedir(), '.local/state', 'cstcloud-latex-sync', 'web-token')
  }
}

export async function readBridgeToken(env = process.env) {
  const file = await resolveTokenFile(env)
  const token = JSON.parse(await readFile(file, 'utf8'))
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    throw Error('Invalid latex-sync service token')
  }
  return token
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = parseBridgePort(process.argv[2])
  const token = await readBridgeToken()
  const input = createInterface({ input: process.stdin })
  input.on('line', async line => {
    let request
    try { request = JSON.parse(line) } catch { return }
    if (!Number.isSafeInteger(request?.id) || typeof request.method !== 'string') return
    let result
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sync-Token': token },
        body: JSON.stringify({ method: request.method, input: request.input }),
        signal: AbortSignal.timeout(82000)
      })
      if (!response.ok) throw Error('Service unavailable')
      result = await response.json()
    } catch {
      result = null
    }
    process.stdout.write(JSON.stringify({ id: request.id, result }) + '\n')
  })
}
