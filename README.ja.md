# void-plugin-cdt

[English](README.md) · [npm](https://www.npmjs.com/package/void-plugin-cdt)

[Void](https://void.cloud/reference/api/plugin) で作ったアプリを Cloudflare Workers にデプロイするときに、再訪時の JS 転送量を減らす非公式プラグインです。Vite で辞書付き Brotli（`dcb`）を事前生成し、ブラウザが同じ辞書を持っているときに Void middleware が元の JS と同じ URL で配信します。辞書が一致しない場合やブラウザが未対応の場合は通常の JS を返します。

**公開 JS 専用です。** グローバル middleware の追加で、無料だった静的配信にも Worker 料金が発生することがあります。デプロイ前に[料金とルーティング](#料金とルーティング)を確認してください。検証した環境は Void 1.18.1、Vite 8.4.4、Node.js 24.24.0 です。

## 導入

既存の Void アプリで `pnpm add void-plugin-cdt` を実行します。Vite のプラグイン一覧の最後に追加し、middleware は別ファイルで読み込みます。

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

対象の JS は `ASSETS` から直接返すので、必要なアクセス制御は CDT よりも前に配置してください。Vite の `base` は `/`、チャンク名は重複しない英数字と `_`、`.`、`-` を想定します。例は `assets/[name]-[hash].js` です。ハッシュ付き JS は長期キャッシュし、固定 URL は再検証します。辞書や配信物に個人情報や秘密情報を入れないでください。

## 2 回のビルドで試す

```sh
pnpm exec vite build
out=.cloudflare/output/v1/workers/default/assets
prev=$(mktemp -d)
cp -R "$out/." "$prev/"
pnpm exec vite preview --port 5200
```

Chrome で `http://localhost:5200` を開き、遅延読み込みされる画面を表示します。preview を停止して画面の見出しなどを変更し、同じシェルで実行します。

```sh
CDT_PREVIOUS_DIR="$prev" pnpm exec vite build
cat "$out/cdt-manifest.json"
pnpm exec vite preview --port 5200
```

キャッシュを有効にした同じプロファイルで再訪し、リクエストの `Available-Dictionary`、応答の `Content-Encoding: dcb` と変更後の表示を確認します。本番は HTTPS を使ってください。開発サーバーでは辞書を生成しません。

| オプション | 既定値 | 用途 |
| --- | --- | --- |
| `previousDir` | `CDT_PREVIOUS_DIR` | 直前に配信した信頼できるビルドの `cdt-manifest.json` と `assets/` があるディレクトリ。同じ論理名の旧 JS を辞書にして `.prev.dcb` を生成します。 |
| `shared` | `'shared'` | 最初に読み込む既存のチャンク名。動的 import 先の `.dcb` を生成します。別の名前に変更でき、`false` で無効になります。チャンクの分割はアプリ側で行います。 |
| `routing` | `'preserve'` | Void の生成したルールを保持します。公開 SPA 向けに `'public-spa'` を選べます。 |

前回ビルドも共通チャンクもなければ、初回は辞書の登録だけです。辞書付きファイルは 36 B のヘッダー込みで通常の Brotli（品質 11）より小さいときだけ出力します。CI ではビルド先の外に前回の成果物を復元し、実際に配信するビルドに環境変数を渡します。`void deploy --platform cloudflare` で再ビルドするときも同様です。

## 料金とルーティング

既定では [Void の生成ルール](https://void.cloud/guide/edge/static-assets#navigation-and-middleware) を維持します。グローバル middleware により HTML や CSS も Worker を通る場合があります。既に Worker が動いている場合は増えた呼び出しと CPU 時間だけが追加分です。

[Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) は月額 $5 に月間 1,000 万リクエストと 3,000 万 CPU ms を含みます。以下は**両方の枠を使い切った後**、Worker 1 回あたり CPU 1 ms、ほかのサービスを除いた試算です。100 万回の追加呼び出しでリクエスト $0.30 と CPU $0.02 がかかります。

| 100 万ページ表示の例 | 1 表示の課金対象リクエスト | 追加料金 |
| --- | ---: | ---: |
| 静的配信のみ | 0 | $0.00 |
| 7 本すべて Worker 経由 | 7 | $2.24 |
| 公開 SPA で JS 2 本だけ Worker 経由 | 2 | $0.64 |
| Workers Caching を有効にして 7 本すべてヒット | 7 | $2.10 |

`cdtPlugin({ routing: 'public-spa' })` は `/api` と `/__void` および各配下、辞書付きファイルを生成できた JS だけを Worker 優先にします。辞書を持たない訪問者でも対象 URL のリクエストには Worker が動きます。ほかのファイルは静的配信でき、辞書の登録には `_headers` を使います。

**ページやアセットの認証、リダイレクト、SSR、独自ヘッダーなどを middleware に依存する場合は有効にしないでください。** アプリの処理を通らず配信される場合があります。Void が出力するプレビュー用とデプロイ用の設定を書き換えるため、更新時にはルールを確認してください。既存の `_headers` がある場合、想定外のルールや Cloudflare の[経路数](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first)・[ヘッダー数](https://developers.cloudflare.com/workers/static-assets/headers/)の上限を超える場合はビルドを止めます。

[Workers Caching](https://developers.cloudflare.com/workers/cache/#pricing) は `Vary` に対応しており、ヒット時に CPU を節約できます。ただし有効にするとキャッシュヒットや静的アセットもリクエスト課金の対象です。このプラグインは設定を変更しません。ブラウザ内でキャッシュが完結し、通信しなかった分の料金はかかりません。

## 実測結果

見出しを変更した後、同じ Chrome プロファイルで再訪しました。パッケージを入れたローカルの preview では、変更された JS 2 本が通常の Brotli で 4,488 B、辞書付きで **150 B（72 B + 78 B、96.7% 減）** でした。[切り出し元の Cloudflare 実験](https://cdt-void-cloudflare.mizchi.workers.dev/#dashboard)では CDT 無効時の Zstandard で 5,364 B、辞書付きで 150 B でした。

対象は JS 2 本の本体のみです。ヘッダーや HTML は含みません。初回訪問や辞書が消えた場合、変更が大きい場合は効果が変わります。ビルド時間と配信ファイル数も増えるため、転送量と合わせて確認してください。

[MIT](LICENSE)
