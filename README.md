# void-plugin-cdt

[日本語](README.ja.md) · [npm](https://www.npmjs.com/package/void-plugin-cdt) · [Contributing](CONTRIBUTING.md)

Ship smaller JavaScript updates to returning visitors of a [Void](https://void.cloud/reference/api/plugin) app on Cloudflare Workers. The Vite plugin builds dictionary-compressed Brotli files. The Void middleware serves one at the original JS URL when the browser offers the matching dictionary. Browsers without a match get the ordinary asset.

**Use this for public JS only.** A global Void middleware can turn free static requests into billable Worker requests. Read [Routing and cost](#routing-and-cost) before deploying. This is an experimental, independent plugin tested with Void 1.18.1, Vite 8.4.4 and Node.js 24.24.0.

Try the [runnable demo](examples/README.md) with `just demo v1` and `just demo v2`, or [see how CDT works](#how-compression-dictionary-transport-works).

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

## How Compression Dictionary Transport works

[Compression Dictionary Transport (CDT)](https://www.rfc-editor.org/rfc/rfc9842.html) lets the browser reuse bytes it already has to decompress a new response. A small edit changes the content hash in the JS URL, so the browser needs the new file. With CDT, Brotli can refer back to unchanged sequences in the old JS. The browser reconstructs the complete new script before running it.

### A returning visitor

In the [original trial](#original-trial-results), a heading changed in `Dashboard`. The diagram uses example hashes and abbreviates the dictionary digest. The **78 B** response is for this one chunk.

```mermaid
sequenceDiagram
    participant B as Browser
    participant S as Void on Cloudflare
    B->>S: GET /assets/Dashboard-a1.js
    S-->>B: v1 JS + Use-As-Dictionary
    Note over B: Keep decoded v1 as a dictionary
    Note over B,S: Vite builds v2 using v1 from previousDir
    B->>S: GET /assets/Dashboard-b2.js<br/>Accept-Encoding: br, dcb<br/>Available-Dictionary: :…:<br/>Dictionary-ID: "Dashboard"
    Note over S: Match v1 in the manifest
    S-->>B: Content-Encoding: dcb (78 B)<br/>Use-As-Dictionary
    Note over B: Decode with v1, run v2 (8,291 B)<br/>and keep v2 for the next update
```

The v1 response advertises `Use-As-Dictionary: match="/assets/Dashboard-*.js", match-dest=("script"), id="Dashboard"`. The pattern covers both URLs. On the v2 request the browser sends the **digest** of one dictionary as `Available-Dictionary` (base64 between colons). The dictionary itself stays on the device.

### Which path serves a script?

A fresh browser cache hit needs no network request. For a full GET of a JS file in the manifest, the Worker chooses among files that Vite has already compressed. The browser always requests the JS URL.

```mermaid
flowchart TD
    A["GET a JS chunk"] -->|public-spa, no variant| S["Static JS + _headers"]
    A -->|All other cases| W["Void Worker checks<br/>cdt-manifest.json"]
    W -->|No usable match| J["Ordinary JS from ASSETS"]
    W -->|Previous version| P["Read .prev.dcb"]
    W -->|Shared chunk| C["Read .dcb"]
    P --> V["Check size and DCB header"]
    C --> V
    V -->|Invalid or missing| J
    V -->|Valid| B["Content-Encoding: dcb"]
```

- **First visit.** An eagerly loaded `shared` chunk can already serve as a dictionary for a later dynamic import on the same visit. Without a usable dictionary the browser gets ordinary JS.
- **Return visit.** If both dictionaries match a script, the [longer match wins](https://www.rfc-editor.org/rfc/rfc9842.html#section-2.2.3). The browser prefers `/assets/Dashboard-*.js` over `/assets/*`. The Worker can only use the dictionary the browser actually offers.
- **Fallback.** The Worker requires an explicit `dcb` with positive quality, a matching SHA-256 and a matching `Dictionary-ID` when supplied. A missing or invalid compressed file also falls back to ordinary JS. Negotiated responses use `Vary: Accept-Encoding, Available-Dictionary, Dictionary-ID` to keep cached variants separate.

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

With no previous build and no matching shared chunk, the first release only advertises dictionaries. In the manifest, `br` is the size at Brotli quality 11. Only variants smaller than `br` after adding the 36-byte DCB header are emitted.

## Browser support

[MDN compatibility data](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Use-As-Dictionary#browser_compatibility) as of 2026-12-18 lists **Chrome 130+ and Firefox 161+**. **Safari, including iOS Safari, does not support CDT** and receives the ordinary script. A request routed through the Worker still counts even when the browser cannot use a dictionary.

Use same-origin HTTPS for production. In our tests Chrome 159 used `dcb` on localhost. Firefox 162 used ordinary JS on HTTP localhost and negotiated `dcb` on the [HTTPS trial](https://cdt-void-cloudflare.mizchi.workers.dev/#dashboard). A supported browser can also evict or decline a dictionary.

## What Cloudflare handles

Cloudflare's [Shared Dictionaries passthrough beta](https://developers.cloudflare.com/changelog/post/2026-04-30-shared-dictionaries-passthrough-beta/) forwards dictionary headers and precompressed responses. It separates cache entries by `Available-Dictionary` and `Accept-Encoding`. **Turning it on alone does not produce any deltas.** Here Vite builds the files, and Void selects the response. The [Cloudflare announcement](https://blog.cloudflare.com/shared-dictionaries/) describes managed compression as Phase 2 and automatic dictionary selection as Phase 3.

If you proxy an origin through a Cloudflare zone, check [`shared_dictionary_mode` and its limitations](https://developers.cloudflare.com/speed/optimization/content/shared-dictionaries/). Use `passthrough` and disable body rewriting on these paths. The plugin does not configure the zone or enable Workers Caching.

## Routing and cost

Serving static assets directly is free. Choosing a response based on request headers adds a Worker invocation to an otherwise static path. The default keeps [Void's generated routing](https://void.cloud/guide/edge/static-assets#navigation-and-middleware). With global middleware, **even HTML, CSS and unchanged JS may invoke the Worker**. If you already run a Worker on those paths, count only new requests and additional CPU time.

For a **public, static SPA** with API endpoints under `/api`, use `cdtPlugin({ routing: 'public-spa' })` to reduce Worker calls. It changes the generated preview and Cloudflare routing so only `/api`, `/__void`, their subpaths and JS with a smaller variant are Worker-first. Other files can be served directly, with dictionary advertisements in `_headers`. Requests to a negotiated URL still run the Worker even if the browser has no dictionary.

**Do not opt in if pages or assets require auth, redirects, SSR, custom middleware or response headers.** Those requests can bypass application code. This mode expects Void's default output layout and catch-all rule. It rejects an existing `_headers` file, unexpected rules and configurations exceeding Cloudflare's [100 routing entries](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first) or [header limits](https://developers.cloudflare.com/workers/static-assets/headers/). Inspect generated rules when upgrading Void.

[Workers Paid pricing](https://developers.cloudflare.com/workers/platform/pricing/) includes 10 million requests and 30 million CPU ms per month in the $5 base plan. The estimates below assume **both allowances are exhausted**, 1 ms of CPU per Worker invocation, and no other services. One million extra invocations cost $0.30 for requests plus $0.02 for CPU. These are estimates, not measured bills.

| Original seven-request trial, 1 million page views | Billed requests per view | Additional cost |
| --- | ---: | ---: |
| Static assets served directly | 0 | $0.00 |
| All seven requests run a Worker | 7 | $2.24 |
| Public SPA, two JS requests run a Worker | 2 | $0.64 |
| Workers Caching enabled, seven cache hits | 7 | $2.10 |

[Workers Caching](https://developers.cloudflare.com/workers/cache/#pricing) honors `Vary` and can save CPU time. Cache hits and static asset requests are still billable when enabled. This plugin leaves the setting alone. Check the number of requests reaching the Worker before enabling it. A browser cache hit that makes no network request adds no Worker request.

## Original trial results

The original seven-request test app and the smaller [five-request example](examples/README.md) have different bundles. The numbers here refer to the original app.

After a small heading edit, Chrome on the same profile downloaded **150 B** for the two updated JS files (72 B entry, 78 B route). A build of the same files with ordinary Brotli took 4,488 B. The packed plugin reproduced this 96.7% reduction in local preview. In the [original Cloudflare trial](https://cdt-void-cloudflare.mizchi.workers.dev/#dashboard), the baseline with CDT disabled used Zstandard and transferred 5,364 B. These are response bodies for two scripts, excluding HTTP headers and the rest of the page. A new visitor has no previous-version dictionary.

## Scope

- Native Void apps, Vite base `/` and unique, stable chunk names. Use `assets/[name]-[hash].js` or `assets/[name].[hash].js` with letters, digits, `_`, `.` and `-`. Hashed JS is cached as immutable. Fixed URLs must revalidate.
- Publish only public assets. Build output includes the manifest and compressed sidecars. Never include personalized data or secrets in a dictionary. Check any CDN in front of Workers preserves negotiated responses.
- Extra build time and artifact storage depend on the number and size of chunks. Large changes, cold visits or dictionary eviction reduce savings. A smaller response body alone does not imply a faster page.

[MIT](LICENSE)
