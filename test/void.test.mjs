import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { brotliDecompressSync } from 'node:zlib'

const vite = resolve('node_modules/vite/bin/vite.js')
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

test('a Void app can upgrade from default routing to public SPA with both dictionaries', t => {
  const root = mkdtempSync(resolve('test', 'app-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, contents) => writeFileSync(resolve(root, file), contents)
  const worker = resolve(root, '.cloudflare/output/v1/workers/default')
  const assets = resolve(worker, 'assets')
  const previous = resolve(root, 'v1')
  const manifest = () => json(resolve(assets, 'cdt-manifest.json')).chunks
  const rules = () => json(resolve(worker, 'worker.config.json')).assets.runWorkerFirst
  const build = options => {
    write('vite.config.ts', `
      import { voidPlugin } from 'void'
      import { cdtPlugin } from 'void-plugin-cdt'
      export default {
        plugins: [voidPlugin(), cdtPlugin(${JSON.stringify(options)})],
        environments: { client: { build: { rollupOptions: { output: {
          manualChunks(id) { if (id.endsWith('/common.js')) return 'common' },
        } } } } },
      }
    `)
    try {
      execFileSync(process.execPath, [vite, 'build'], { cwd: root, stdio: 'pipe' })
    } catch (error) {
      throw new Error(error.stderr.toString(), { cause: error })
    }
  }

  mkdirSync(resolve(root, 'middleware'))
  write('middleware/01.cdt.ts', "export { default } from 'void-plugin-cdt/middleware'")
  write('void.config.ts', "export default { worker: { compatibility_date: '2026-03-24' } }")
  write('index.html', '<script type="module" src="/main.js"></script>')
  write('main.js', `import { words } from './common.js'
    console.log(words)
    window.load = () => import('./panel.js')
    window.small = () => import('./small.js')`)
  const data = JSON.stringify(Array.from({ length: 128 }, (_, i) => sha(String(i))))
  write('common.js', 'export const words = ' + data)
  write('small.js', 'export const answer = 42')
  write('panel.js', 'export const panel = ' + data + '; console.log("before")')
  build({ shared: 'common' })
  assert.deepEqual(rules(), ['/**'])
  const first = manifest()
  assert.equal(first.common.match, '/assets/*')
  assert.equal(first.panel.match, '/assets/panel-*.js')
  assert.equal(first.small.dcb, undefined)
  assert.equal(first.panel.dcb.dictionary, 'common')
  cpSync(assets, previous, { recursive: true })

  write('panel.js', 'export const panel = ' + data + '; console.log("after")')
  const options = { routing: 'public-spa', shared: 'common', previousDir: previous }
  build(options)
  const current = manifest()
  const read = file => readFileSync(resolve(assets, file))
  assert.equal(current.common.prevDcb, undefined)
  assert.equal(current.panel.prevDcb.dictionarySha256, first.panel.sha256)
  assert.notEqual(current.panel.file, first.panel.file)
  for (const [variant, dictionary] of [
    [current.panel.dcb, read(current.common.file)],
    [current.panel.prevDcb, readFileSync(resolve(previous, first.panel.file))],
  ]) {
    const bytes = read(variant.file)
    assert.ok(bytes.length < current.panel.br)
    assert.equal(bytes.length, variant.size)
    assert.equal(bytes.readUInt32BE(0), 0xff444342)
    assert.equal(bytes.subarray(4, 36).toString('hex'), sha(dictionary))
    assert.deepEqual(brotliDecompressSync(bytes.subarray(36), { dictionary }), read(current.panel.file))
  }

  const paths = Object.values(current).filter(c => c.dcb || c.prevDcb).map(c => '/' + c.file)
  assert.deepEqual(rules().sort(), ['/api', '/api/*', '/__void', '/__void/*', ...paths].sort())
  assert.deepEqual(json(resolve(root, 'dist/ssr/wrangler.json')).assets.run_worker_first, rules())
  const headers = read('_headers').toString()
  assert.ok(headers.includes('/' + current.common.file + '\n  Use-As-Dictionary: match="/assets/*"'))
  assert.ok(!headers.includes(current.panel.file))

  mkdirSync(resolve(root, 'public'))
  write('public/_headers', '/*\n  X-App: demo\n')
  assert.throws(() => build(options), /would overwrite _headers/)
  write('v1/' + first.panel.file, 'changed')
  assert.throws(() => build({ previousDir: previous }), /Previous CDT hash mismatch/)
})
