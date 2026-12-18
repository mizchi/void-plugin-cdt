# void-plugin-cdt

[日本語](README.ja.md) · [npm](https://www.npmjs.com/package/void-plugin-cdt) · [Contributing](CONTRIBUTING.md)

Ship smaller JavaScript updates to returning visitors of a [Void](https://void.cloud/reference/api/plugin) app on Cloudflare Workers. The Vite plugin builds dictionary-compressed Brotli files. The Void middleware serves one at the original JS URL when the browser offers the matching dictionary. Browsers without a match get the ordinary asset.

**Use this for public JS only.** A global Void middleware can turn free static requests into billable Worker requests. Read [Routing and cost](#routing-and-cost) before deploying. This is an experimental, independent plugin tested with Void 1.18.1, Vite 8.4.4 and Node.js 24.24.0.

## Install

In an existing Void application targeting Cloudflare Workers, run `pnpm add void-plugin-cdt`.

## Quick start

Keep your existing Vite plugins and put CDT last.

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import { voidPlugin } from 'void'
import { cdtPlugin } from 'void-plugin-cdt'

export default defineConfig({
  plugins: [voidPlugin(), cdtPlugin()],
})
```

```ts
// middleware/99.cdt.ts
export { default } from 'void-plugin-cdt/middleware'
```

Place any required access checks before CDT. It answers known JS requests directly from `ASSETS`, so later middleware will not run for them. Keep Node's compression code in the Vite config.

## Try two releases

The first build advertises JS as dictionaries. Save its entire client assets directory **outside the next build output**. Only use artifacts you trust from the previous deployment of the same app.

```sh
pnpm exec vite build
out=.cloudflare/output/v1/workers/default/assets
prev=$(mktemp -d)
cp -R "$out/." "$prev/"
pnpm exec vite preview --port 5200
```

Load the page in a compatible browser at `http://localhost:5200`, visit a lazy route and stop preview. Change a string in that route, then run the next build in the same shell.

```sh
CDT_PREVIOUS_DIR="$prev" pnpm exec vite build
cat "$out/cdt-manifest.json"
pnpm exec vite preview --port 5200
```

Revisit the same URL with the same profile and browser caching enabled. A successful negotiation shows `Available-Dictionary` on the request and `Content-Encoding: dcb` on the response. Check the rendered change, too. In CI, pass the restored directory to the build that actually deploys, including `void deploy --platform cloudflare` if it rebuilds. Use HTTPS in production. Dev mode does not generate dictionaries.

| `cdtPlugin` option | Default | Effect |
| --- | --- | --- |
| `previousDir` | `CDT_PREVIOUS_DIR` | Read `cdt-manifest.json` and original JS from the last release. Changed chunks with the same logical name can get a `.prev.dcb` file. |
| `shared` | `'shared'` | Use an existing, eagerly loaded chunk of this name as a dictionary for dynamic imports. Set a different name or `false`. The plugin does not split chunks for you. |
| `routing` | `'preserve'` | Keep Void's routing. Choose `'public-spa'` only under the conditions below. |

With no previous build and no matching shared chunk, the first release only advertises dictionaries. In the manifest, `br` is the size at Brotli quality 11. Only variants smaller than `br` after adding the 36-byte DCB header are emitted. Each negotiated response varies on `Accept-Encoding`, `Available-Dictionary` and `Dictionary-ID`. The browser can reuse the decoded JS as a dictionary for the next release. See [RFC 9842](https://www.rfc-editor.org/rfc/rfc9842.html#section-2.2.3).

## Routing and cost

The default keeps [Void's generated routing](https://void.cloud/guide/edge/static-assets#navigation-and-middleware). With global middleware, **even HTML, CSS and unchanged JS may invoke the Worker**. If you already run a Worker on those paths, count only new requests and additional CPU time.

For a **public, static SPA** with API endpoints under `/api`, use `cdtPlugin({ routing: 'public-spa' })` to reduce Worker calls. It changes the generated preview and Cloudflare routing so only `/api`, `/__void`, their subpaths and JS with a smaller variant are Worker-first. Other files can be served directly, with dictionary advertisements in `_headers`. Requests to a negotiated URL still run the Worker even if the browser has no dictionary.

**Do not opt in if pages or assets require auth, redirects, SSR, custom middleware or response headers.** Those requests can bypass application code. This mode expects Void's default output layout and catch-all rule. It rejects an existing `_headers` file, unexpected rules and configurations exceeding Cloudflare's [100 routing entries](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first) or [header limits](https://developers.cloudflare.com/workers/static-assets/headers/). Inspect generated rules when upgrading Void.

[Workers Paid pricing](https://developers.cloudflare.com/workers/platform/pricing/) includes 10 million requests and 30 million CPU ms per month in the $5 base plan. The estimates below assume **both allowances are exhausted**, 1 ms of CPU per Worker invocation, and no other services. One million extra invocations cost $0.30 for requests plus $0.02 for CPU. These are estimates, not measured bills.

| Example for 1 million page views | Billed requests per view | Additional cost |
| --- | ---: | ---: |
| Static assets served directly | 0 | $0.00 |
| All seven requests run a Worker | 7 | $2.24 |
| Public SPA, two JS requests run a Worker | 2 | $0.64 |
| Workers Caching enabled, seven cache hits | 7 | $2.10 |

[Workers Caching](https://developers.cloudflare.com/workers/cache/#pricing) honors `Vary` and can save CPU time. Cache hits and static asset requests are still billable when enabled. This plugin leaves the setting alone. Check the number of requests reaching the Worker before enabling it. A browser cache hit that makes no network request adds no Worker request.

## What changed in the demo

After a small heading edit, Chrome on the same profile downloaded **150 B** for the two updated JS files (72 B entry, 78 B route). A build of the same files with ordinary Brotli took 4,488 B. The packed plugin reproduced this 96.7% reduction in local preview. In the [original Cloudflare trial](https://cdt-void-cloudflare.mizchi.workers.dev/#dashboard), the baseline with CDT disabled used Zstandard and transferred 5,364 B. These are response bodies for two scripts, excluding HTTP headers and the rest of the page. A new visitor has no previous-version dictionary.

## Scope

- Native Void apps, Vite base `/` and unique, stable chunk names. Use `assets/[name]-[hash].js` or `assets/[name].[hash].js` with letters, digits, `_`, `.` and `-`. Hashed JS is cached as immutable. Fixed URLs must revalidate.
- Publish only public assets. Build output includes the manifest and compressed sidecars. Never include personalized data or secrets in a dictionary. Check any CDN in front of Workers preserves negotiated responses.
- Extra build time and artifact storage depend on the number and size of chunks. Large changes, cold visits or dictionary eviction reduce savings. A smaller response body alone does not imply a faster page.

[MIT](LICENSE)
