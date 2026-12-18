# void-plugin-cdt

[日本語](README.ja.md) · [npm](https://www.npmjs.com/package/void-plugin-cdt) · [Contributing](CONTRIBUTING.md)

Reduce JavaScript downloads in [Void](https://void.cloud/reference/api/plugin) apps on Cloudflare Workers with Compression Dictionary Transport (CDT). A browser can use an earlier script as a dictionary to decompress a lazy import or an updated version of the same script. In the [included demo](#run-the-included-demo), Chrome downloaded **120 B** for two updated scripts that took **1,836 B** with ordinary Brotli.

**Use this for public JS only.** A global Void middleware can turn free static requests into billable Worker requests. Read [Routing and cost](#routing-and-cost) before deploying. This is an experimental, independent plugin tested with Void 1.18.1, Vite 8.4.4 and Node.js 24.24.0.

[Run the demo](#run-the-included-demo) · [Follow a request](#how-compression-dictionary-transport-works) · [Check browser support](#browser-support) · [What Cloudflare handles](#what-cloudflare-handles)

## Install

In an existing Void application targeting Cloudflare Workers, run `pnpm add void-plugin-cdt`. Keep your existing Vite plugins and put CDT last.

## Quick start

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

## Run the included demo

From a checkout of this repository, [install the toolchain](CONTRIBUTING.md) and start the [public SPA example](examples/public-spa/). No Cloudflare account is required.

```sh
just init
just demo v1
```

1. Open [localhost:5200](http://localhost:5200/) in a fresh Chrome profile. Leave caching enabled and click **Load dashboard**. The browser can use the `shared` chunk it just downloaded to decode Dashboard.
2. Stop preview with Ctrl+C and run `just demo v2`. This changes a version label and builds against the saved v1 assets.
3. Reopen the same URL in the same profile and click **Load dashboard** again. Check for **Dashboard · v2** and `Content-Encoding: dcb` on the updated scripts in the Network panel.

| Visit | Script | Dictionary | Build-time Brotli | Chrome 159 received |
| --- | --- | --- | ---: | ---: |
| First visit to v1 | Dashboard | Shared chunk | 500 B | 255 B |
| Return after v2 deploy | index | v1 index | 1,336 B | 68 B |
| Return after v2 deploy | Dashboard | v1 Dashboard | 500 B | 52 B |

The **93.5% reduction** covers the two changed v2 script bodies. The example deliberately repeats a glossary across chunks to make dictionary reuse easy to observe. See the [example configuration](examples/public-spa/vite.config.ts) and [measurement notes](examples/README.md).

## How Compression Dictionary Transport works

[Compression Dictionary Transport (CDT)](https://www.rfc-editor.org/rfc/rfc9842.html) lets the browser reuse bytes it already has to decompress a new response. A small edit changes the content hash in the JS URL, so the browser needs the new file. With CDT, Brotli can refer back to unchanged sequences in the old JS. The browser reconstructs the complete new script before running it.

### How the build creates a delta

1. [The Vite plugin](src/index.ts) pairs a changed chunk with the previous build's JS by logical name, even when the URL hash changes. For dynamic imports it also tries the current build's `shared` chunk. Each candidate is a separate dictionary.
2. For each candidate, Node compresses the **entire new JS** with Brotli quality 11. [Shared Brotli](https://www.rfc-editor.org/rfc/rfc9841.html#section-3.2) lets the encoder refer to matching bytes in the dictionary by distance and length. In the [Dashboard trace](examples/README.md#inside-a-52-byte-update), the decoder copies 1,034 bytes from v1, inserts the character `2`, then copies 215 more bytes.
3. The plugin prefixes each stream with the [36-byte DCB header](https://www.rfc-editor.org/rfc/rfc9842.html#section-4) and keeps it only if the result beats ordinary Brotli at the same quality. Both variants can survive. The Worker selects a prebuilt file using the one dictionary the browser offers.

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

With no previous build and no matching shared chunk, the first release only advertises dictionaries.

## Browser support

Use same-origin HTTPS in production. The support column follows [MDN compatibility data](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Use-As-Dictionary#browser_compatibility) as of 2026-12-18.

| Browser | CDT support | What to expect |
| --- | --- | --- |
| Chrome | 130+ | Chrome 159 negotiated `dcb` on HTTP localhost and HTTPS. |
| Firefox | 161+ | Firefox 162 received ordinary JS on HTTP localhost and negotiated `dcb` on the [HTTPS trial](https://cdt-void-cloudflare.mizchi.workers.dev/#dashboard). |
| Safari, including iOS Safari | No | The same URL serves ordinary JS. The application still runs. |

A supported browser may evict or decline a dictionary. A request routed through the Worker still counts even when the browser receives ordinary JS.

## What Cloudflare handles

**Does enabling Cloudflare Shared Dictionaries replace this plugin?** The [passthrough beta](https://developers.cloudflare.com/changelog/post/2026-04-30-shared-dictionaries-passthrough-beta/) still requires an origin that produces dictionary-compressed responses. This plugin supplies that behavior for Void.

| Component | Responsibility |
| --- | --- |
| Vite plugin at build time | Compress JS against the shared chunk or the previous build. Record smaller variants and their dictionary hashes in `cdt-manifest.json`. |
| Void middleware at request time | Check the browser's offer and serve the matching prebuilt file or ordinary JS at the original URL. |
| Cloudflare passthrough on a proxied zone | Forward dictionary headers and encoded bodies. Separate cache entries by `Available-Dictionary` and `Accept-Encoding`. |

If you proxy an origin through a Cloudflare zone, check [`shared_dictionary_mode` and its limitations](https://developers.cloudflare.com/speed/optimization/content/shared-dictionaries/). Use `passthrough` and disable body rewriting on these paths. The plugin does not configure the zone or enable Workers Caching.

### What would still help after Phase 2?

The [Cloudflare roadmap](https://blog.cloudflare.com/shared-dictionaries/) describes edge-managed compression in Phase 2 and automatic dictionary selection in Phase 3. If managed delivery covers your routes, you may be able to remove the CDT middleware and its Worker invocations.

The build still lets you compare chunk layouts **before deployment**. For the same v2 Dashboard, `cdt-manifest.json` reports 500 B with ordinary Brotli, 255 B with the current shared chunk and 52 B with v1 Dashboard. The shared chunk can help on a first visit. Only visitors who kept v1 can use the 52 B file. You can compare both cases in CI without serving traffic. Cloudflare's managed encoder may produce different sizes.

## Routing and cost

Serving static assets directly is free. Choosing a response based on request headers adds a Worker invocation to an otherwise static path. The default keeps [Void's generated routing](https://void.cloud/guide/edge/static-assets#navigation-and-middleware). With global middleware, **even HTML, CSS and unchanged JS may invoke the Worker**. If you already run a Worker on those paths, count only new requests and additional CPU time.

For a **public, static SPA** with API endpoints under `/api`, use `cdtPlugin({ routing: 'public-spa' })` to reduce Worker calls. It changes the generated preview and Cloudflare routing so only `/api`, `/__void`, their subpaths and JS with a smaller variant are Worker-first. Other files can be served directly, with dictionary advertisements in `_headers`. Requests to a negotiated URL still run the Worker even if the browser has no dictionary.

**Do not opt in if pages or assets require auth, redirects, SSR, custom middleware or response headers.** Those requests can bypass application code. This mode expects Void's default output layout and catch-all rule. It rejects an existing `_headers` file, unexpected rules and configurations exceeding Cloudflare's [100 routing entries](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first) or [header limits](https://developers.cloudflare.com/workers/static-assets/headers/). Inspect generated rules when upgrading Void.

[Workers Paid pricing](https://developers.cloudflare.com/workers/platform/pricing/) includes 10 million requests and 30 million CPU ms per month in the $5 base plan. The estimates below assume **both allowances are exhausted**, 1 ms of CPU per Worker invocation, and no other services. One million extra invocations cost $0.30 for requests plus $0.02 for CPU. Within both allowances, the overage is $0.

For the [included demo](#run-the-included-demo), a cold visit including the dashboard click fetches five files. At one million such visits, routing all five through the Worker would cost **$1.60** extra. With `public-spa`, v1 routes only Dashboard through the Worker (**$0.32**), and v2 routes index and Dashboard (**$0.64**). The original trial below fetched seven files per cold visit.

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
