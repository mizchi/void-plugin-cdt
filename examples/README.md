# Try CDT on a public Void SPA

This [Void app](public-spa/) uses the package built from this checkout. It demonstrates a shared dictionary on the first visit and a previous-version dictionary after a deploy. The demo runs locally. No Cloudflare credentials are needed.

## Run two versions

From the repository root, [install the toolchain](../CONTRIBUTING.md) and run the following commands.

```sh
just init
just demo v1
```

1. Open [localhost:5200](http://localhost:5200/) in Chrome with a fresh profile. Keep the browser cache enabled. Click **Load dashboard** and check for **Dashboard · v1**.
2. In Network, inspect `Dashboard-….js`. With the shared dictionary available, the request has `Dictionary-ID: "shared"` and the response has `Content-Encoding: dcb`.
3. Stop preview with Ctrl+C. Run `just demo v2`. The recipe rebuilds using the v1 assets saved in `public-spa/.cdt-v1/`.
4. Revisit the same URL in the same profile and click **Load dashboard**. Check for **Dashboard · v2**. This time the browser can offer `"index"` and `"Dashboard"` for the two changed scripts. The table displays the browser's encoded and decoded body sizes. A cached entry can report a body size without a network transfer.

The [Vite configuration](public-spa/vite.config.ts) puts [the glossary](public-spa/glossary.json) in an eagerly loaded `shared` chunk. [Dashboard.js](public-spa/Dashboard.js) deliberately loads the same text through `?raw` to give this tiny example enough repeated bytes. In a real app, use naturally overlapping chunks. Only the version label changes in v2. That also changes the import URL in the entry script.

| Script | Dictionary offered | Ordinary Brotli at build time | Chrome 159 received |
| --- | --- | ---: | ---: |
| v1 Dashboard | shared | 500 B | 255 B |
| v2 index | v1 index | 1,336 B | 68 B |
| v2 Dashboard | v1 Dashboard | 500 B | 52 B |

These body sizes include the DCB header and exclude HTTP headers. Results depend on the build and dictionary availability.

## Inside a 52-byte update

Only one byte of the 1,250-byte Dashboard script changed. The version label went from `v1` to `v2`. [The plugin](../src/index.ts) passes both complete byte sequences to Node's Brotli encoder, with v1 as the external dictionary and v2 as the input.

At quality 11, the [Brotli 1.2.1 encoder](https://github.com/google/brotli/blob/v1.2.1/c/enc/backward_references_hq.c#L814-L931) searches for matching sequences in the input history and dictionary. It uses a cost model to choose where to emit literal bytes and where to copy a match. A second pass uses the costs estimated from the first pass's commands. These choices depend on the encoder. The [Shared Brotli format](https://www.rfc-editor.org/rfc/rfc9841.html#section-3.2) defines how to decode the resulting references.

We decoded `Dashboard-….js.prev.dcb` with logging enabled in the [reference decoder](https://github.com/google/brotli/blob/v1.2.1/c/dec/decode.c#L2026-L2195). The two commands below reconstructed v2 byte for byte. Offsets start at zero.

| Output position | Insert literal bytes | Copy from v1 | Backward distance |
| ---: | --- | --- | ---: |
| 0 | None | 1,034 B starting at offset 0 | 1,250 |
| 1,034 | One byte, ASCII `2` (`0x32`) | 215 B starting at offset 1,035 | 1,250 |

The [DCB body](https://www.rfc-editor.org/rfc/rfc9842.html#section-4) contains 4 magic bytes (`ff 44 43 42`), the 32-byte SHA-256 digest of v1 and a 16-byte Brotli stream. The change also replaced the eight-byte Dashboard hash in the entry script's import URL. Its stream took 32 B plus the same 36 B of framing, bringing the update to **52 + 68 = 120 B**.

### Compare both dictionaries before deployment

After running both demo versions, inspect the v2 manifest from the repository root.

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
const dir = 'examples/public-spa/.cloudflare/output/v1/workers/default/assets'
const { chunks } = JSON.parse(readFileSync(dir + '/cdt-manifest.json', 'utf8'))
console.table(Object.entries(chunks).map(([name, c]) => ({
  name, brotli: c.br, shared: c.dcb?.size ?? '—', previous: c.prevDcb?.size ?? '—',
})))
JS
```

Compare a proposed chunk split with the current one using the same v1 snapshot. Check `shared` for first visits and `previous` for returning visitors. For v2 Dashboard, both candidates beat 500 B of ordinary Brotli. A visitor with just the shared chunk can receive 255 B, while a visitor with v1 Dashboard can receive 52 B. A missing value means no smaller file was emitted for that candidate. Actual savings also depend on which dictionaries browsers retain.

## Deployment cautions

- **Cost.** Selecting an encoding by request headers adds a Worker to a normally free static asset path. This demo fetches HTML, CSS and three scripts on a cold visit including the button click. With global middleware, five Worker calls per page would cost **$1.60 per million page views**. With `public-spa` only Dashboard needs a Worker on v1 (**$0.32**), and index and Dashboard on v2 (**$0.64**). Estimates assume 1 ms CPU per call and exhausted [Workers Paid allowances](https://developers.cloudflare.com/workers/platform/pricing/). Requests within both allowances have no overage. Workers Caching can also make static requests billable.
- **Routing.** The [middleware](public-spa/middleware/99.cdt.ts) reads the assets directly. `public-spa` lets other static requests bypass middleware. Keep `routing: 'preserve'` for pages or assets that depend on authentication, redirects or SSR. Review [routing limits](../README.md#routing-and-cost).
- **Browsers.** [Chrome 130+ and Firefox 161+ support CDT](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Use-As-Dictionary#browser_compatibility). Use same-origin HTTPS when testing Firefox. Safari receives ordinary JS. A Worker invocation still counts on an unsupported browser.
- **Cloudflare.** [Shared Dictionaries passthrough](https://developers.cloudflare.com/speed/optimization/content/shared-dictionaries/) handles forwarding and caching. You still need a build that creates the compressed files and a server that selects them. See [what Cloudflare handles](../README.md#what-cloudflare-handles).

## 日本語で試す

リポジトリ直下で `just init`、`just demo v1` を実行します。Chrome で [localhost:5200](http://localhost:5200/) を開き、キャッシュを有効にしたまま **Load dashboard** を押します。`Dashboard · v1` が表示されたら Ctrl+C で停止し、`just demo v2` を実行します。同じプロファイルで同じ URL を開き直し、再度ボタンを押して `Dashboard · v2` を確認してください。

Chrome 159 では v1 の Dashboard は共通辞書で 255 B、更新後の JS 2 本は前版を辞書にして計 120 B でした。静的配信に分岐処理を追加するため、辞書を使えない Safari でも対象 URL は Worker 課金の対象です。月間枠を超えた後、CPU 1 ms/回で 100 万表示あたり v1 は $0.32、v2 は $0.64、全 5 本を Worker に通すと $1.60 の試算です。デプロイ前に[対応ブラウザ](../README.ja.md#ブラウザ対応)と[料金・認証上の制約](../README.ja.md#料金とルーティング)を確認してください。
