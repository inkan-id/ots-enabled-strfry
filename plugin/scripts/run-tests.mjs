import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const defaultTests = [
  'test/core.test.ts',
  'test/sideindex-codec.test.ts',
  'test/filesideindex.test.ts',
  'test/composed.test.ts',
  'test/smoke-storemiss.test.ts',
]

const tests = process.argv.slice(2)
const entries = tests.length > 0 ? tests : defaultTests
const tmp = mkdtempSync(join(tmpdir(), 'ots-plugin-tests-'))

try {
  for (const entry of entries) {
    const abs = resolve(entry)
    const out = join(tmp, entry.replace(/[\/\\:]/g, '_') + '.mjs')
    await build({
      entryPoints: [abs],
      outfile: out,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      logLevel: 'silent',
    })

    console.error(`\n==> ${entry}`)
    const result = spawnSync(process.execPath, [out], { stdio: 'inherit' })
    if (result.status !== 0) {
      process.exit(result.status ?? 1)
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
