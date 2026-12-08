import path from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, link, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { SyncError } from './remote.mjs'

const MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_BINARY_BYTES = 50 * 1024 * 1024

export function shQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

export function validateRelative(relative) {
  if (!relative || typeof relative !== 'string' || relative.includes('\\') || relative.split('/').some(p => !p || p === '.' || p === '..') || path.posix.isAbsolute(relative)) {
    throw new SyncError('invalid_path', '文件路径无效。')
  }
  return relative
}

export function localFilePath(root, relative) {
  validateRelative(relative)
  const file = path.resolve(root, relative)
  if (!file.startsWith(path.resolve(root) + path.sep)) throw new SyncError('invalid_path', '文件不能位于绑定目录外。')
  return file
}

export function remoteFilePath(root, relative) {
  validateRelative(relative)
  const normalizedRoot = path.posix.resolve(root)
  const file = path.posix.resolve(normalizedRoot, relative)
  const prefix = normalizedRoot === '/' ? '/' : normalizedRoot + '/'
  if (!file.startsWith(prefix)) throw new SyncError('invalid_path', '文件不能位于绑定目录外。')
  return file
}

function runSshCommand(target, script, { stdin = '', timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const args = [
      '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8'
    ]
    if (target.sshPort) args.push('-p', String(target.sshPort))
    args.push('--', target.sshHost, 'sh', '-s')
    const child = spawn('ssh', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const outChunks = []
    const errChunks = []
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(Object.assign(Error(`SSH connection to ${target.sshHost} timed out.`), { code: 'ETIMEDOUT' }))
    }, timeoutMs)
    child.stdout.on('data', chunk => outChunks.push(chunk))
    child.stderr.on('data', chunk => errChunks.push(chunk))
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(outChunks),
        stderr: Buffer.concat(errChunks).toString('utf8')
      })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(script + (stdin ? '\n' + stdin : ''))
  })
}

export function createLocalFs() {
  const fs = {
    isRemote: false,
    hostKey: 'local',
    isAbsolute: p => typeof p === 'string' && path.isAbsolute(p),
    resolve: p => path.resolve(p),
    join: (...parts) => path.join(...parts),
    dirname: p => path.dirname(p),
    basename: p => path.basename(p),
    resolveFile: (root, rel) => localFilePath(root, rel),
    async stat(p) {
      const info = await stat(p)
      return { isDirectory: info.isDirectory(), isFile: info.isFile(), isSymbolicLink: info.isSymbolicLink(), size: info.size, mtimeMs: info.mtimeMs, mode: info.mode, dev: info.dev, ino: info.ino }
    },
    async lstat(p) {
      const info = await lstat(p)
      return { isDirectory: info.isDirectory(), isFile: info.isFile(), isSymbolicLink: info.isSymbolicLink(), size: info.size, mtimeMs: info.mtimeMs, mode: info.mode, dev: info.dev, ino: info.ino }
    },
    async mkdir(dir, options) { await mkdir(dir, options) },
    async isDirEmpty(dir) {
      let info
      try { info = await lstat(dir) }
      catch (error) {
        if (error.code === 'ENOENT') return true
        throw error
      }
      if (!info.isDirectory()) throw new SyncError('upload_input', '请选择一个有效的本地文件夹。')
      const entries = await readdir(dir)
      return entries.length === 0
    },
    async listDir(requested) {
      const preferred = process.platform === 'linux' && (await stat('/mnt/data').catch(() => null))?.isDirectory()
        ? '/mnt/data'
        : homedir()
      const directory = path.resolve(requested ?? preferred)
      const parent = path.dirname(directory)
      let entries
      try { entries = await readdir(directory, { withFileTypes: true }) }
      catch { throw Error('无法读取此目录，请检查访问权限或选择其他目录。') }
      const children = entries.filter(entry => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        .map(entry => ({ name: entry.name, path: path.join(directory, entry.name) }))
      const places = [{ name: '主目录', path: homedir() }]
      if (preferred !== homedir()) places.push({ name: preferred, path: preferred })
      if (process.platform === 'win32' && directory === parent) {
        const drives = await Promise.all('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async letter => {
          const root = letter + ':\\'
          return (await stat(root).catch(() => null))?.isDirectory() ? { name: root, path: root } : null
        }))
        places.push(...drives.filter(Boolean))
      }
      return { directory, parent: parent === directory ? null : parent, children, places }
    },
    async listTree(root, maxItems = 1000) {
      const budget = { count: 0, truncated: false }
      const walk = async (dir, prefix = '') => {
        let entries
        try { entries = await readdir(dir, { withFileTypes: true }) }
        catch { return [] }
        const dirs = []
        const files = []
        for (const entry of entries) {
          if (budget.count >= maxItems) { budget.truncated = true; break }
          if (entry.name === '.git' || entry.name === 'node_modules' || entry.name.startsWith('.latex-sync-') || /^(Thumbs\.db|desktop\.ini)$/i.test(entry.name)) continue
          if (entry.isSymbolicLink()) continue
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) {
            budget.count++
            dirs.push({ name: entry.name, path: rel, kind: 'dir', children: await walk(full, rel) })
          } else if (entry.isFile()) {
            budget.count++
            const info = await lstat(full).catch(() => null)
            files.push({ name: entry.name, path: rel, kind: 'file', size: info?.size ?? 0 })
          }
        }
        dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        return [...dirs, ...files]
      }
      return { root, entries: await walk(root), truncated: budget.truncated }
    },
    async readTextSnapshot(root, relative) {
      const file = localFilePath(root, relative)
      let current = path.resolve(root)
      for (const part of relative.split('/')) {
        current = path.join(current, part)
        if ((await lstat(current)).isSymbolicLink()) throw new SyncError('symlink', '不跟随稿件目录中的符号链接。')
      }
      const info = await lstat(file)
      if (!info.isFile() || info.size > MAX_TEXT_BYTES) throw new SyncError('invalid_file', '仅同步不超过 2 MiB 的普通文本文件。')
      const raw = await readFile(file)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/\r\n/g, '\n')
      return { file, text, raw, mode: info.mode }
    },
    async readBinary(root, relative) {
      const file = localFilePath(root, relative)
      let current = path.resolve(root)
      for (const part of relative.split('/')) {
        current = path.join(current, part)
        if ((await lstat(current)).isSymbolicLink()) throw new SyncError('symlink', '不跟随稿件目录中的符号链接。')
      }
      const info = await lstat(file)
      if (!info.isFile() || info.size > MAX_BINARY_BYTES) throw new SyncError('invalid_file', '仅支持不超过 50 MiB 的普通文件。')
      const buffer = await readFile(file)
      return { file, buffer, mode: info.mode }
    },
    async writeText(root, relative, text, { exclusive = true } = {}) {
      const target = localFilePath(root, relative)
      let parent = path.resolve(root)
      for (const part of relative.split('/').slice(0, -1)) {
        parent = path.join(parent, part)
        await mkdir(parent, { recursive: true })
        if ((await lstat(parent)).isSymbolicLink()) throw new SyncError('symlink', '初始拉取不跟随本地符号链接。')
      }
      await writeFile(target, text, { encoding: 'utf8', flag: exclusive ? 'wx' : 'w' })
    },
    async replaceText(root, relative, expected, text) {
      const { file } = expected
      const staging = await mkdtemp(path.join(path.dirname(file), '.latex-sync-'))
      const original = path.join(staging, 'original')
      const replacement = path.join(staging, 'replacement')
      let preserve = false
      try {
        const content = expected.raw.includes(Buffer.from('\r\n')) ? text.replace(/\n/g, '\r\n') : text
        if (Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new SyncError('invalid_file', '远端文本文件超过 2 MiB。')
        await writeFile(replacement, content, { encoding: 'utf8', mode: expected.mode & 0o777, flag: 'wx' })
        const latest = await fs.readTextSnapshot(root, relative)
        if (!latest.raw.equals(expected.raw)) throw new SyncError('conflict', '拉取期间本地文件也发生修改，已暂停同步。')
        await rename(file, original)
        try {
          const info = await lstat(original)
          if (!info.isFile() || !(await readFile(original)).equals(expected.raw)) {
            throw new SyncError('conflict', '拉取期间本地文件也发生修改，已暂停同步。')
          }
          await link(replacement, file)
        } catch (error) {
          try { await link(original, file) }
          catch (restore) {
            preserve = true
            if (restore.code === 'EEXIST') throw new SyncError('conflict', `拉取期间本地文件被重新保存。原文件保留在 ${original}，请核对后重启同步。`)
            throw new SyncError('uncertain', `无法恢复本地文件。原文件保留在 ${original}，请手动恢复。`)
          }
          throw error
        }
      } finally {
        if (!preserve) await rm(staging, { recursive: true, force: true }).catch(() => {})
      }
    },
    async writeBinary(root, relative, buffer, { exclusive = true } = {}) {
      const target = localFilePath(root, relative)
      let parent = path.resolve(root)
      for (const part of relative.split('/').slice(0, -1)) {
        parent = path.join(parent, part)
        await mkdir(parent, { recursive: true })
        if ((await lstat(parent)).isSymbolicLink()) throw new SyncError('symlink', '初始拉取不跟随本地符号链接。')
      }
      await writeFile(target, buffer, { flag: exclusive ? 'wx' : 'w' })
    },
    async replaceBinary(root, relative, expected, buffer) {
      const { file } = expected
      const staging = await mkdtemp(path.join(path.dirname(file), '.latex-sync-'))
      const original = path.join(staging, 'original')
      const replacement = path.join(staging, 'replacement')
      let preserve = false
      try {
        await writeFile(replacement, buffer, { mode: expected.mode & 0o777, flag: 'wx' })
        const latest = await fs.readBinary(root, relative)
        if (!latest.buffer.equals(expected.buffer)) throw new SyncError('conflict', '拉取期间本地文件也发生修改，已暂停同步。')
        await rename(file, original)
        try { await link(replacement, file) }
        catch (error) {
          try { await link(original, file) }
          catch {
            preserve = true
            throw new SyncError('uncertain', `无法恢复本地文件。原文件保留在 ${original}，请手动恢复。`)
          }
          throw error
        }
      } finally {
        if (!preserve) await rm(staging, { recursive: true, force: true }).catch(() => {})
      }
    },
    async rename(from, to) { await rename(from, to) },
    async quarantine(directory) {
      const parent = path.dirname(directory)
      if (parent === directory) throw Error('A filesystem root cannot be moved.')
      const recovery = await mkdtemp(path.join(parent, '.latex-sync-trash-'))
      const destination = path.join(recovery, path.basename(directory))
      try { await rename(directory, destination) }
      catch (error) { await rmdir(recovery).catch(() => {}); throw error }
      return destination
    },
    async folderIdentity(directory) {
      try {
        const info = await lstat(directory, { bigint: true })
        return info.isDirectory() ? `${info.dev}:${info.ino}` : false
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
        return false
      }
    },
    async childIdentity(root, relative) {
      let current = root
      let identity
      for (const segment of relative.split('/')) {
        if (!segment || ['.', '..'].includes(segment) || /[\\:*?"<>|]/.test(segment)) return false
        current = path.join(current, segment)
        identity = await fs.folderIdentity(current)
        if (!identity) return identity
      }
      return identity
    }
  }
  return fs
}

export function createSshFs(target, { exec = runSshCommand } = {}) {
  const hostKey = target.sshPort ? `${target.sshHost}:${target.sshPort}` : target.sshHost
  const run = async (script, options) => {
    const res = await exec(target, script, options)
    return res
  }
  const sshFs = {
    isRemote: true,
    hostKey,
    target,
    isAbsolute: p => typeof p === 'string' && path.posix.isAbsolute(p),
    resolve: p => path.posix.resolve(p),
    join: (...parts) => path.posix.join(...parts),
    dirname: p => path.posix.dirname(p),
    basename: p => path.posix.basename(p),
    resolveFile: (root, rel) => remoteFilePath(root, rel),
    async testConnection() {
      try {
        const res = await run('printf "OK\\n"', { timeoutMs: 10000 })
        if (res.code === 0 && res.stdout.toString('utf8').trim() === 'OK') {
          return { reachable: true, message: `已通过 SSH 连接到 ${target.sshHost}` }
        }
        return { reachable: false, message: `无法通过 SSH 连接到 ${target.sshHost}，请检查 SSH 免密登录配置。` }
      } catch {
        return { reachable: false, message: `无法通过 SSH 连接到 ${target.sshHost}，请检查网络与 SSH 配置。` }
      }
    },
    async lstat(p) {
      const q = shQuote(p)
      const res = await run(`
if [ -L ${q} ]; then printf "L\\n"; exit 0; fi
if [ ! -e ${q} ]; then exit 2; fi
if [ -d ${q} ]; then
  id=$(stat -c '%d:%i' ${q} 2>/dev/null || stat -f '%d:%i' ${q} 2>/dev/null || echo '0:0')
  printf "D\\t%s\\n" "$id"
elif [ -f ${q} ]; then
  meta=$(stat -c '%s:%Y:%d:%i' ${q} 2>/dev/null || stat -f '%z:%m:%d:%i' ${q} 2>/dev/null || echo '0:0:0:0')
  printf "F\\t%s\\n" "$meta"
else
  printf "O\\n"
fi
`)
      if (res.code === 2) throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
      if (res.code !== 0) throw Error('无法访问远程路径。')
      const line = res.stdout.toString('utf8').trim()
      if (line === 'L') return { isDirectory: false, isFile: false, isSymbolicLink: true, size: 0, mtimeMs: 0, mode: 0o644, dev: 0, ino: 0 }
      if (line.startsWith('D\t')) {
        const [dev, ino] = line.slice(2).split(':')
        return { isDirectory: true, isFile: false, isSymbolicLink: false, size: 0, mtimeMs: 0, mode: 0o755, dev, ino }
      }
      if (line.startsWith('F\t')) {
        const [size, mtimeSec, dev, ino] = line.slice(2).split(':')
        return { isDirectory: false, isFile: true, isSymbolicLink: false, size: Number(size) || 0, mtimeMs: (Number(mtimeSec) || 0) * 1000, mode: 0o644, dev, ino }
      }
      return { isDirectory: false, isFile: false, isSymbolicLink: false, size: 0, mtimeMs: 0, mode: 0o644, dev: 0, ino: 0 }
    },
    async stat(p) { return sshFs.lstat(p) },
    async mkdir(dir, { recursive = false } = {}) {
      const q = shQuote(dir)
      const script = recursive
        ? `mkdir -p -- ${q}`
        : `if [ -e ${q} ] || [ -L ${q} ]; then exit 17; fi; mkdir -- ${q}`
      const res = await run(script)
      if (res.code === 17) throw Object.assign(Error('EEXIST'), { code: 'EEXIST' })
      if (res.code !== 0) throw Error('无法在远程主机新建文件夹。')
    },
    async isDirEmpty(dir) {
      const q = shQuote(dir)
      const res = await run(`
if [ ! -e ${q} ] && [ ! -L ${q} ]; then printf "EMPTY\\n"; exit 0; fi
if [ ! -d ${q} ] || [ -L ${q} ]; then exit 20; fi
found=$(ls -A -- ${q} 2>/dev/null | head -n 1)
if [ -z "$found" ]; then printf "EMPTY\\n"; else printf "NONEMPTY\\n"; fi
`)
      if (res.code === 20) throw new SyncError('upload_input', '请选择一个有效的远程文件夹。')
      if (res.code !== 0) throw Error('无法读取远程目录。')
      return res.stdout.toString('utf8').trim() === 'EMPTY'
    },
    async listDir(requested) {
      const reqPart = requested ? shQuote(requested) : '""'
      const res = await run(`
home_dir="$HOME"
req=${reqPart}
if [ -z "$req" ]; then
  if [ -d /mnt/data ]; then target=/mnt/data; else target="$home_dir"; fi
else
  target="$req"
fi
if [ ! -d "$target" ]; then exit 2; fi
target=$(cd -- "$target" 2>/dev/null && pwd -P) || exit 2
printf "DIR\\t%s\\n" "$target"
printf "HOME\\t%s\\n" "$home_dir"
if [ -d /mnt/data ]; then printf "MNT\\t/mnt/data\\n"; fi
for entry in "$target"/* "$target"/.[!.]* "$target"/..?*; do
  [ -e "$entry" ] || continue
  [ -d "$entry" ] || continue
  [ -L "$entry" ] && continue
  base=$(basename -- "$entry")
  printf "CHILD\\t%s\\n" "$base"
done
`)
      if (res.code !== 0) throw Error('无法读取此远程目录，请检查访问权限或选择其他目录。')
      const lines = res.stdout.toString('utf8').split(/\r?\n/).filter(Boolean)
      let directory = requested || '/', home = '/', hasMnt = false
      const names = []
      for (const line of lines) {
        const [kind, ...rest] = line.split('\t')
        const value = rest.join('\t')
        if (kind === 'DIR') directory = value
        else if (kind === 'HOME') home = value
        else if (kind === 'MNT') hasMnt = true
        else if (kind === 'CHILD' && value) names.push(value)
      }
      names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      const parent = path.posix.dirname(directory)
      const places = [{ name: '主目录', path: home }]
      if (hasMnt && home !== '/mnt/data') places.push({ name: '/mnt/data', path: '/mnt/data' })
      return {
        directory,
        parent: parent === directory ? null : parent,
        children: names.map(name => ({ name, path: path.posix.join(directory, name) })),
        places
      }
    },
    async listTree(root, maxItems = 1000) {
      const q = shQuote(path.posix.resolve(root))
      const res = await run(`
root=${q}
if [ ! -d "$root" ]; then exit 2; fi
cd -- "$root" || exit 2
find . -mindepth 1 \\( -name '.git' -o -name 'node_modules' -o -name '.latex-sync-*' \\) -prune -o \\( -type d -printf 'D\\t%P\\n' -o -type f -printf 'F\\t%s\\t%P\\n' \\) 2>/dev/null${maxItems === Infinity ? '' : ` | head -n ${maxItems + 1}`}
`)
      if (res.code !== 0) return { root, entries: [], truncated: false }
      const lines = res.stdout.toString('utf8').split(/\r?\n/).filter(Boolean)
      const truncated = lines.length > maxItems
      const sliced = lines.slice(0, maxItems)
      const rootNode = { children: new Map() }
      const ensureDir = relPath => {
        const parts = relPath.split('/').filter(Boolean)
        let cur = rootNode
        let acc = ''
        for (const part of parts) {
          acc = acc ? `${acc}/${part}` : part
          if (!cur.children.has(part)) {
            cur.children.set(part, { name: part, path: acc, kind: 'dir', children: new Map() })
          }
          cur = cur.children.get(part)
        }
        return cur
      }
      for (const line of sliced) {
        const parts = line.split('\t')
        if (parts[0] === 'D' && parts[1]) {
          ensureDir(parts[1])
        } else if (parts[0] === 'F' && parts[2]) {
          const rel = parts[2]
          const base = path.posix.basename(rel)
          if (/^(Thumbs\.db|desktop\.ini)$/i.test(base)) continue
          const dirPart = path.posix.dirname(rel)
          const parentNode = dirPart === '.' ? rootNode : ensureDir(dirPart)
          parentNode.children.set(base, { name: base, path: rel, kind: 'file', size: Number(parts[1]) || 0 })
        }
      }
      const serialize = map => {
        const dirs = []
        const files = []
        for (const node of map.values()) {
          if (node.kind === 'dir') dirs.push({ name: node.name, path: node.path, kind: 'dir', children: serialize(node.children) })
          else files.push(node)
        }
        dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        return [...dirs, ...files]
      }
      return { root, entries: serialize(rootNode.children), truncated }
    },
    async readTextSnapshot(root, relative) {
      const file = remoteFilePath(root, relative)
      const qRoot = shQuote(path.posix.resolve(root))
      const qRel = shQuote(relative)
      const res = await run(`
root=${qRoot}
cur="$root"
IFS='/'
for part in ${qRel}; do
  cur="$cur/$part"
  if [ -L "$cur" ]; then exit 40; fi
done
if [ ! -e "$cur" ]; then exit 2; fi
if [ ! -f "$cur" ]; then exit 22; fi
size=$(wc -c < "$cur")
if [ "$size" -gt ${MAX_TEXT_BYTES} ]; then exit 27; fi
cat -- "$cur"
`)
      if (res.code === 2) throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
      if (res.code === 40) throw new SyncError('symlink', '不跟随稿件目录中的符号链接。')
      if (res.code === 22 || res.code === 27) throw new SyncError('invalid_file', '仅同步不超过 2 MiB 的普通文本文件。')
      if (res.code !== 0) throw Error('无法读取远程文件。')
      const raw = res.stdout
      const text = new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/\r\n/g, '\n')
      return { file, text, raw, mode: 0o644 }
    },
    async readBinary(root, relative) {
      const file = remoteFilePath(root, relative)
      const qRoot = shQuote(path.posix.resolve(root))
      const qRel = shQuote(relative)
      const res = await run(`
root=${qRoot}
cur="$root"
IFS='/'
for part in ${qRel}; do
  cur="$cur/$part"
  if [ -L "$cur" ]; then exit 40; fi
done
if [ ! -e "$cur" ]; then exit 2; fi
if [ ! -f "$cur" ]; then exit 22; fi
size=$(wc -c < "$cur")
if [ "$size" -gt ${MAX_BINARY_BYTES} ]; then exit 27; fi
cat -- "$cur"
`, { timeoutMs: 60000 })
      if (res.code === 2) throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
      if (res.code === 40) throw new SyncError('symlink', '不跟随稿件目录中的符号链接。')
      if (res.code === 22 || res.code === 27) throw new SyncError('invalid_file', '仅支持不超过 50 MiB 的普通文件。')
      if (res.code !== 0) throw Error('无法读取远程文件。')
      return { file, buffer: res.stdout, mode: 0o644 }
    },
    async writeBinary(root, relative, buffer, { exclusive = true } = {}) {
      const file = remoteFilePath(root, relative)
      const dir = path.posix.dirname(file)
      const qDir = shQuote(dir)
      const qFile = shQuote(file)
      const b64 = Buffer.from(buffer).toString('base64')
      const script = `
mkdir -p -- ${qDir}
if [ -L ${qDir} ] || [ -L ${qFile} ]; then exit 40; fi
${exclusive ? `if [ -e ${qFile} ]; then exit 17; fi` : ''}
tmp=$(mktemp ${qDir}/.latex-sync-tmp-XXXXXX)
base64 -d <<'__LATEX_SYNC_EOF__' > "$tmp"
${b64}
__LATEX_SYNC_EOF__
mv -f -- "$tmp" ${qFile}
`
      const res = await run(script, { timeoutMs: 60000 })
      if (res.code === 17) throw Object.assign(Error('EEXIST'), { code: 'EEXIST' })
      if (res.code === 40) throw new SyncError('symlink', '初始拉取不跟随远程符号链接。')
      if (res.code !== 0) throw Error('写入远程文件失败。')
    },
    async writeText(root, relative, text, { exclusive = true } = {}) {
      return sshFs.writeBinary(root, relative, Buffer.from(text, 'utf8'), { exclusive })
    },
    async replaceText(root, relative, expected, text) {
      const latest = await sshFs.readTextSnapshot(root, relative)
      if (!latest.raw.equals(expected.raw)) throw new SyncError('conflict', '拉取期间远程本地文件也发生修改，已暂停同步。')
      const content = expected.raw.includes(Buffer.from('\r\n')) ? text.replace(/\n/g, '\r\n') : text
      if (Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new SyncError('invalid_file', '远端文本文件超过 2 MiB。')
      await sshFs.writeText(root, relative, content, { exclusive: false })
    },
    async replaceBinary(root, relative, expected, buffer) {
      const latest = await sshFs.readBinary(root, relative)
      if (!latest.buffer.equals(expected.buffer)) throw new SyncError('conflict', '拉取期间远程本地文件也发生修改，已暂停同步。')
      await sshFs.writeBinary(root, relative, buffer, { exclusive: false })
    },
    async rename(from, to) {
      const res = await run(`mv -- ${shQuote(from)} ${shQuote(to)}`)
      if (res.code !== 0) throw Error('无法重命名远程文件夹。')
    },
    async quarantine(directory) {
      const parent = path.posix.dirname(directory)
      if (parent === directory) throw Error('A filesystem root cannot be moved.')
      const base = path.posix.basename(directory)
      const qParent = shQuote(parent)
      const qDir = shQuote(directory)
      const qBase = shQuote(base)
      const res = await run(`
recovery=$(mktemp -d ${qParent}/.latex-sync-trash-XXXXXX)
dest="$recovery/"${qBase}
mv -- ${qDir} "$dest" || { rmdir "$recovery" 2>/dev/null || true; exit 1; }
printf "%s\\n" "$dest"
`)
      if (res.code !== 0) throw Error('无法将远程文件夹移至可恢复目录。')
      return res.stdout.toString('utf8').trim()
    },
    async folderIdentity(directory) {
      try {
        const info = await sshFs.lstat(directory)
        return info.isDirectory ? `${info.dev}:${info.ino}` : false
      } catch (error) {
        if (error.code === 'ENOENT') return null
        return false
      }
    },
    async childIdentity(root, relative) {
      let current = path.posix.resolve(root)
      let identity
      for (const segment of relative.split('/')) {
        if (!segment || ['.', '..'].includes(segment) || /[\\:*?"<>|]/.test(segment)) return false
        current = path.posix.join(current, segment)
        identity = await sshFs.folderIdentity(current)
        if (!identity) return identity
      }
      return identity
    },
    async scanDocs(root, names) {
      if (!names.length) return new Map()
      const qRoot = shQuote(path.posix.resolve(root))
      const checks = names.map(name => {
        const qName = shQuote(name)
        const qFull = shQuote(remoteFilePath(root, name))
        return `if [ -L ${qFull} ]; then printf "L\\t%s\\n" ${qName}; elif [ -f ${qFull} ]; then m=$(stat -c '%s:%Y' ${qFull} 2>/dev/null || stat -f '%z:%m' ${qFull} 2>/dev/null || echo '0:0'); printf "F\\t%s\\t%s\\n" "$m" ${qName}; else printf "M\\t%s\\n" ${qName}; fi`
      }).join('\n')
      const res = await run(`cd -- ${qRoot} 2>/dev/null || exit 2\n${checks}`)
      if (res.code !== 0) return null
      const result = new Map()
      for (const line of res.stdout.toString('utf8').split(/\r?\n/).filter(Boolean)) {
        const [kind, a, b] = line.split('\t')
        if (kind === 'F' && b) result.set(b, { state: 'file', sig: a })
        else if (kind === 'M' && a) result.set(a, { state: 'missing', sig: '' })
        else if (kind === 'L' && a) result.set(a, { state: 'symlink', sig: '' })
      }
      return result
    }
  }
  return sshFs
}
