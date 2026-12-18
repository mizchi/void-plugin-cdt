import assert from 'node:assert/strict'
import { test } from 'node:test'
import middleware from 'void-plugin-cdt/middleware'

const path = '/assets/panel-v2.js'
const shared = Buffer.alloc(32, 33)
const prev = Buffer.alloc(32, 171)
const body = digest => Buffer.concat([Buffer.from([255, 68, 67, 66]), digest, Buffer.from('payload')])
const variant = (digest, file) => ({ dictionarySha256: digest.toString('hex'), size: body(digest).length, file })
const manifest = { version: 1, chunks: {
  panel: {
    file: path.slice(1), match: '/assets/panel-*.js', immutable: true,
    dcb: { ...variant(shared, 'shared.dcb'), dictionary: 'common' },
    prevDcb: variant(prev, 'prev.dcb'),
  },
} }

function binding(sidecar) {
  return { async fetch(request) {
    switch (new URL(request.url).pathname) {
      case '/cdt-manifest.json': return Response.json(manifest)
      case '/shared.dcb': return new Response(sidecar ?? body(shared))
      case '/prev.dcb': return new Response(body(prev))
      case path: return new Response('original', { headers: { Vary: 'Origin, Accept-Encoding' } })
      default: return new Response('missing', { status: 404 })
    }
  } }
}

const available = digest => ':' + digest.toString('base64') + ':'
function get(headers = {}, { url = path, method, cf, assets = binding() } = {}) {
  const raw = new Request('https://example.org' + url, {
    method,
    headers: { 'Accept-Encoding': 'gzip, dcb', 'Available-Dictionary': available(shared), ...headers },
  })
  raw.cf = cf
  return middleware({ req: { raw, path: url }, env: { ASSETS: assets } }, async () => new Response('next'))
}

for (const [label, headers, digest] of [
  ['shared default', {}, shared],
  ['named shared', { 'Dictionary-ID': '"common"' }, shared],
  ['unquoted ID', { 'Dictionary-ID': 'common' }, shared],
  ['previous', { 'Available-Dictionary': available(prev), 'Dictionary-ID': '"panel"' }, prev],
  ['optional ID', { 'Available-Dictionary': available(prev).replace('=', '') }, prev],
  ['positive quality', { 'Accept-Encoding': 'br, DCB;q=0.2' }, shared],
]) {
  test(label + ' returns the exact variant and registers the decoded JS for the next release', async () => {
    const res = await get(headers)
    assert.equal(res.headers.get('Content-Encoding'), 'dcb')
    assert.equal(res.headers.get('Vary'), 'Accept-Encoding, Available-Dictionary, Dictionary-ID')
    assert.match(res.headers.get('Cache-Control'), /immutable/)
    assert.equal(res.headers.get('Use-As-Dictionary'), 'match="/assets/panel-*.js", match-dest=("script"), id="panel"')
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), body(digest))
  })
}

for (const headers of [
  { 'Dictionary-ID': '"panel"' }, { 'Dictionary-ID': '' }, { 'Available-Dictionary': ':aGVsbG8=:' },
  { 'Available-Dictionary': '' }, { 'Available-Dictionary': available(Buffer.alloc(32)) },
  { 'Accept-Encoding': 'br, *' }, { 'Accept-Encoding': 'dcb;q=0, *' }, { 'Accept-Encoding': 'dcb;q=1.1' },
  { 'Accept-Encoding': 'dcb, dcb;q=0.000' },
]) {
  test(JSON.stringify(headers) + ' keeps original JS and merges Vary', async () => {
    const res = await get(headers)
    assert.equal(res.headers.get('Content-Encoding'), null)
    assert.equal(res.headers.get('Vary'), 'Origin, Accept-Encoding, Available-Dictionary, Dictionary-ID')
    assert.match(res.headers.get('Use-As-Dictionary'), /id="panel"/)
    assert.equal(await res.text(), 'original')
  })
}

test('uses the original client encoding when Cloudflare rewrites the header', async () => {
  const res = await get({ 'Accept-Encoding': 'br, gzip' }, { cf: { clientAcceptEncoding: 'dcb' } })
  assert.equal(res.headers.get('Content-Encoding'), 'dcb')
  assert.equal(await (await get({}, { cf: { clientAcceptEncoding: 'gzip' } })).text(), 'original')
})

test('skips non-assets, missing assets, range requests and manifest failures', async () => {
  for (const options of [
    { url: '/api/hello' }, { url: '/assets/other.js' }, { method: 'HEAD' },
    { assets: null }, { assets: { fetch: async () => new Response('<html>') } },
  ]) assert.equal(await (await get({}, options)).text(), 'next')
  assert.equal(await (await get({ Range: 'bytes=0-10' })).text(), 'next')
})

test('a missing sidecar or one for a different dictionary falls back to the JS', async () => {
  for (const bytes of ['<html>', body(prev)]) {
    const response = await get({}, { assets: binding(bytes) })
    assert.equal(await response.text(), 'original')
  }
})
