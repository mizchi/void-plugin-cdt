import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { brotliDecompressSync } from 'node:zlib'

test('public SPA demo sends only Dashboard through the Worker on v1 and adds index on v2', t => {
  const root = mkdtempSync(resolve('test', 'app-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  cpSync('examples/public-spa', root, {
    recursive: true,
    filter: path => !/(^|\/)\.|\/(dist|node_modules)$/.test(path),
  })

  const worker = resolve(root, '.cloudflare/output/v1/workers/default')
  const assets = resolve(worker, 'assets')
  const previous = resolve(root, '.cdt-v1')
  const read = (file, dir = assets) => readFileSync(resolve(dir, file))
  const build = mode => {
    execFileSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build', '--mode', mode], {
      cwd: root,
      env: { ...process.env, CDT_PREVIOUS_DIR: '' },
    })
    const { chunks } = JSON.parse(read('cdt-manifest.json'))
    const { runWorkerFirst } = JSON.parse(read('worker.config.json', worker)).assets
    const scripts = runWorkerFirst.filter(path => path.startsWith('/assets/'))
    const expected = mode === 'v1' ? [chunks.Dashboard] : [chunks.Dashboard, chunks.index]
    assert.deepEqual(scripts.sort(), expected.map(chunk => '/' + chunk.file).sort())
    return chunks
  }

  const v1 = build('v1')
  const decoded = (variant, dictionary) => brotliDecompressSync(read(variant.file).subarray(36), { dictionary })
  assert.deepEqual(decoded(v1.Dashboard.dcb, read(v1.shared.file)), read(v1.Dashboard.file))
  cpSync(assets, previous, { recursive: true })
  const v2 = build('v2')
  for (const name of ['index', 'Dashboard']) {
    assert.deepEqual(decoded(v2[name].prevDcb, read(v1[name].file, previous)), read(v2[name].file))
  }
})
