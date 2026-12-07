import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

function loadEsbuild() {
  const candidates = [process.env.ESBUILD_PATH, 'esbuild'].filter(Boolean)
  for (const id of candidates) {
    try {
      return require(id)
    } catch {}
  }
  throw new Error('esbuild is required to rebuild src/worker.bundle.mjs (install esbuild or set ESBUILD_PATH).')
}

const esbuild = loadEsbuild()
const outfile = path.join(rootDir, 'src', 'worker.bundle.mjs')

await esbuild.build({
  absWorkingDir: rootDir,
  entryPoints: ['src/worker.mjs'],
  outfile: 'src/worker.bundle.mjs',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  minify: false,
  external: ['playwright', 'playwright-core', 'fsevents'],
  banner: {
    js: [
      '// Bundled from src/worker.mjs (full source in src/). Playwright is loaded lazily at runtime.',
      "import { createRequire as __createRequire } from 'node:module';",
      'const require = __createRequire(import.meta.url);'
    ].join('\n')
  }
})

const size = statSync(outfile).size
console.log(`Built ${path.relative(rootDir, outfile)} (${(size / 1024).toFixed(1)} KB)`)
