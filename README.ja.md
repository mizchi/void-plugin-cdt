# void-plugin-cdt

[English](README.md) · [npm](https://www.npmjs.com/package/void-plugin-cdt)

[Void](https://void.cloud/reference/api/plugin) で作ったアプリを Cloudflare Workers にデプロイするときに、再訪時の JS 転送量を減らす非公式プラグインです。Vite で辞書付き Brotli（`dcb`）を事前生成し、ブラウザが同じ辞書を持っているときに Void middleware が元の JS と同じ URL で配信します。辞書が一致しない場合やブラウザが未対応の場合は通常の JS を返します。

**公開 JS 専用です。** グローバル middleware の追加で、無料だった静的配信にも Worker 料金が発生することがあります。デプロイ前に[料金とルーティング](#料金とルーティング)を確認してください。検証した環境は Void 1.18.1、Vite 8.4.4、Node.js 24.24.0 です。

[設定例とデモ](examples/README.md)はリポジトリ直下で `just init` の後に `just demo v1`、`just demo v2` の順に試せます。[CDT の仕組みと配信経路の図](#compression-dictionary-transport-の仕組み)も参照してください。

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

## Compression Dictionary Transport の仕組み

[Compression Dictionary Transport（CDT）](https://www.rfc-editor.org/rfc/rfc9842.html) は、ブラウザがすでに持っているデータを「辞書」として、新しいレスポンスの展開に使う HTTP の仕組みです。見出しを一つ変えるだけでも、JS のファイル名に含まれるハッシュが変わると、新しい URL から取得し直す必要があります。辞書付き Brotli なら、新旧の JS に共通する部分を旧版のバイト列への参照で表せます。ブラウザが新版の JS 全体を復元してから実行します。

### ビルド時に差分を作る手順

1. [Vite プラグイン](src/index.ts)が、内容の変わった JS を前回ビルドの同名チャンクと組にします。URL のハッシュが変わっても、`Dashboard` のような論理名で対応づけられます。動的 import 先の JS なら、現行ビルドの `shared` チャンクも別の辞書候補として試します。
2. 候補ごとに、辞書の元バイト列を Node.js の `brotliCompressSync` に渡し、**新版の JS 全体**を品質 11 で圧縮します。[Shared Brotli](https://www.rfc-editor.org/rfc/rfc9841.html#section-3.2) は辞書内の一致部分を距離と長さで参照できます。[デコーダーの実測](examples/README.md#inside-a-52-byte-update)では、旧版から 1,034 B をコピーし、文字 `2` を 1 B 挿入し、旧版から 215 B をコピーして Dashboard を復元しました。
3. 各候補に [36 B の DCB ヘッダー](https://www.rfc-editor.org/rfc/rfc9842.html#section-4)を付け、同じ品質の通常 Brotli より小さいものだけを保存します。両方が残ることもあります。配信時はブラウザが提示した一つの辞書に合わせて、Worker が生成済みのファイルを選びます。

たとえば `v1` が `v2` に変わった場合、[Brotli 1.2.1 の品質 11](https://github.com/google/brotli/blob/v1.2.1/c/enc/backward_references_hq.c#L814-L931) では、辞書やすでに処理した部分から一致するバイト列を探します。文字を直接記録する場合とコピー命令を使う場合の符号量を見積もり、最初に選んだ命令列から見積もりを更新して再度探索します。デモの Dashboard では圧縮ストリームが 16 B、識別用の 4 B と辞書の SHA-256（32 B）を合わせて **52 B** でした。

### 更新後に再訪したとき

[実験](#実測結果)で `Dashboard` の見出しを変更したときの流れです。図のファイル名は例で、辞書のハッシュは省略しています。**78 B** はこのチャンク 1 本の転送量です。

```mermaid
sequenceDiagram
    participant B as ブラウザ
    participant S as Cloudflare 上の Void
    B->>S: GET /assets/Dashboard-a1.js
    S-->>B: v1 の JS と Use-As-Dictionary
    Note over B: 展開した v1 を辞書として保存
    Note over B,S: Vite が previousDir の v1 を辞書にして v2 をビルド
    B->>S: GET /assets/Dashboard-b2.js<br/>Accept-Encoding: br, dcb<br/>Available-Dictionary: :…:<br/>Dictionary-ID: "Dashboard"
    Note over S: マニフェストで v1 の辞書を照合
    S-->>B: Content-Encoding: dcb（78 B）<br/>Use-As-Dictionary
    Note over B: v1 で v2 を復元して実行（8,291 B）<br/>次の更新に備えて v2 を辞書に保存
```

v1 の応答ヘッダーは `Use-As-Dictionary: match="/assets/Dashboard-*.js", match-dest=("script"), id="Dashboard"` です。`match` が新旧両方の URL に一致するので、ファイル名が変わっても v1 を辞書に使えます。ブラウザは辞書を一つ選び、その **SHA-256** を base64 にしてコロンで囲み、`Available-Dictionary` で送ります。辞書本体は端末に残ります。

### JS の配信経路

ブラウザのキャッシュだけで応答できれば通信は発生しません。図はマニフェストにある JS 全体を GET する場合です。ブラウザは常に JS の URL を要求し、Worker は Vite が事前に生成したファイルから応答を選びます。

```mermaid
flowchart TD
    A["JS を GET"] -->|public-spa で DCB なし| S["_headers で静的配信"]
    A -->|それ以外| W["Void Worker が<br/>cdt-manifest.json を確認"]
    W -->|一致なし・未対応| J["ASSETS から通常の JS"]
    W -->|前回の同名チャンク| P[".prev.dcb を取得"]
    W -->|共通チャンク| C[".dcb を取得"]
    P --> V["サイズとヘッダーを照合"]
    C --> V
    V -->|不正・欠落| J
    V -->|正常| B["Content-Encoding: dcb"]
```

- **初回訪問**でも、先に読み込んだ `shared` チャンクがあれば、同じ訪問中に動的 import する JS の辞書に使えます。使える辞書がなければ通常の JS を返します。
- **再訪時**に両方の辞書がスクリプトに使える場合、ブラウザは[長い `match` を優先](https://www.rfc-editor.org/rfc/rfc9842.html#section-2.2.3)します。`/assets/*` より `/assets/Dashboard-*.js` が優先されます。Worker が使えるのはブラウザが提示した辞書だけです。
- **通常の JS に戻る場合**もあります。Worker は `dcb` の指定がない場合や `dcb;q=0` の場合、辞書の SHA-256 や指定された `Dictionary-ID` が一致しない場合に通常版を返します。辞書付きファイルが欠落している場合やヘッダーが不正な場合も同じです。配信形式を切り替える応答には `Vary: Accept-Encoding, Available-Dictionary, Dictionary-ID` を付け、キャッシュの混在を防ぎます。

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

前回ビルドも共通チャンクもなければ、初回は辞書の登録だけです。CI ではビルド先の外に前回の成果物を復元し、実際に配信するビルドに環境変数を渡します。`void deploy --platform cloudflare` で再ビルドするときも同様です。

## ブラウザ対応

2026 年 12 月 18 日時点の [MDN 互換性データ](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Use-As-Dictionary#browser_compatibility)では **Chrome 130 以降と Firefox 161 以降**が対応しています。**Safari は iOS 版を含め CDT 未対応**で、通常の JS を受け取ります。未対応のブラウザでも、Worker を経由したリクエストは課金対象です。

本番では同一オリジンの HTTPS を使います。Chrome 159 では localhost で `dcb` を確認しました。Firefox 162 では HTTP の localhost で通常の JS を受け取り、[HTTPS の実験サイト](https://cdt-void-cloudflare.mizchi.workers.dev/#dashboard)で `dcb` を確認しました。対応ブラウザでも辞書が保存されない場合や、キャッシュから消える場合があります。

## Cloudflare が担当する範囲

Cloudflare の [Shared Dictionaries passthrough ベータ](https://developers.cloudflare.com/changelog/post/2026-04-30-shared-dictionaries-passthrough-beta/)は、辞書用ヘッダーと圧縮済みの応答を転送し、`Available-Dictionary` と `Accept-Encoding` でキャッシュを分けます。**有効にするだけでは差分は生成されません。** このプラグインでは Vite が辞書付きファイルを作り、Void が応答を選びます。[Cloudflare の発表](https://blog.cloudflare.com/shared-dictionaries/)では、エッジ側での差分生成が Phase 2、辞書の自動選定が Phase 3 に当たります。

独自ゾーンでオリジンをプロキシする場合は [`shared_dictionary_mode` と制約](https://developers.cloudflare.com/speed/optimization/content/shared-dictionaries/)を確認し、`passthrough` を有効にして対象パスでのレスポンス本文の書き換えを止めます。このプラグインはゾーン設定や Workers Caching を変更しません。

### Phase 2 の後も役立つ場面

Cloudflare のマネージド配信が必要な経路をカバーできれば、CDT 用の middleware と、それに伴う Worker 呼び出しを省ける可能性があります。

ビルド側には、**デプロイ前にチャンク分割の効果を比較できる**利点が残ります。デモの `cdt-manifest.json` では、同じ v2 の Dashboard が通常の Brotli で 500 B、現行の共通辞書で 255 B、旧版辞書で 52 B でした。初回訪問でも共通チャンクを先に取得していれば 255 B で済みます。52 B で済むのは旧版を保持している場合です。CI で両方の条件を比較すれば、チャンク分割を変えたときにどちらの利用者に影響するかを配信前に確認できます。数値はこのビルドの実測で、Phase 2 での圧縮率は未検証です。

## 料金とルーティング

静的アセットを直接配信する場合、リクエストは無料です。CDT ではリクエストヘッダーに応じて配信内容を選ぶため、従来は静的に配信できた URL でも Worker の呼び出しが増えます。既定では [Void の生成ルール](https://void.cloud/guide/edge/static-assets#navigation-and-middleware) を維持するため、グローバル middleware により HTML や CSS も Worker を通る場合があります。既に Worker が動いている場合は増えた呼び出しと CPU 時間だけが追加分です。

[Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) は月額 $5 に月間 1,000 万リクエストと 3,000 万 CPU ms を含みます。以下は**両方の枠を使い切った後**、Worker 1 回あたり CPU 1 ms、ほかのサービスを除いた試算です。100 万回の追加呼び出しでリクエスト $0.30 と CPU $0.02 がかかります。

| 元の実験で 7 本取得する画面を 100 万回表示 | 1 表示の課金対象リクエスト | 追加料金 |
| --- | ---: | ---: |
| 静的配信のみ | 0 | $0.00 |
| 7 本すべて Worker 経由 | 7 | $2.24 |
| 公開 SPA で JS 2 本だけ Worker 経由 | 2 | $0.64 |
| Workers Caching を有効にして 7 本すべてヒット | 7 | $2.10 |

`cdtPlugin({ routing: 'public-spa' })` は `/api` と `/__void` および各配下、辞書付きファイルを生成できた JS だけを Worker 優先にします。辞書を持たない訪問者でも対象 URL のリクエストには Worker が動きます。ほかのファイルは静的配信でき、辞書の登録には `_headers` を使います。

**ページやアセットの認証、リダイレクト、SSR、独自ヘッダーなどを middleware に依存する場合は有効にしないでください。** アプリの処理を通らず配信される場合があります。Void が出力するプレビュー用とデプロイ用の設定を書き換えるため、更新時にはルールを確認してください。既存の `_headers` がある場合、想定外のルールや Cloudflare の[経路数](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first)・[ヘッダー数](https://developers.cloudflare.com/workers/static-assets/headers/)の上限を超える場合はビルドを止めます。

[Workers Caching](https://developers.cloudflare.com/workers/cache/#pricing) は `Vary` に対応しており、ヒット時に CPU を節約できます。ただし有効にするとキャッシュヒットや静的アセットもリクエスト課金の対象です。このプラグインは設定を変更しません。ブラウザ内でキャッシュが完結し、通信しなかった分の料金はかかりません。

## 実測結果

以下は初回に 7 本のリクエストがある元の実験アプリの結果です。リポジトリに同梱した[小さなデモの実測値](examples/README.md#日本語で試す)は、初回に 5 本を取得する別の構成です。

見出しを変更した後、同じ Chrome プロファイルで再訪しました。パッケージを入れたローカルの preview では、変更された JS 2 本が通常の Brotli で 4,488 B、辞書付きで **150 B（72 B + 78 B、96.7% 減）** でした。[切り出し元の Cloudflare 実験](https://cdt-void-cloudflare.mizchi.workers.dev/#dashboard)では CDT 無効時の Zstandard で 5,364 B、辞書付きで 150 B でした。

対象は JS 2 本の本体のみです。ヘッダーや HTML は含みません。初回訪問や辞書が消えた場合、変更が大きい場合は効果が変わります。ビルド時間と配信ファイル数も増えるため、転送量と合わせて確認してください。

[MIT](LICENSE)
