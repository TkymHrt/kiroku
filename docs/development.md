# 開発と検証

[初回起動](../README.md#ローカル起動)の手順で起動すると、日記とメモはブラウザのIndexedDBとローカルD1に保存されます。本番の接続情報は使いません。

## 開発環境

きろくはVoid、Preact 11、TypeScriptで構成し、Cloudflare WorkersとD1で動作します。Windowsでは各コマンドに `mise exec --` を付け、内部ツールも含めてプロジェクトで指定したNodeを使います。Node 24系でVoidのCLIを使うには24.22以降が必要です。Vite+はプロジェクトに含まれるので、グローバルへのインストールは不要です。

| 用途                              | ツールと設定                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Node・Bun・Pythonのバージョン管理 | [mise.toml](../mise.toml)                                                                                               |
| 依存関係の管理                    | Bun、[package.json](../package.json)、[bun.lock](../bun.lock)                                                           |
| 開発・検証・ビルド                | Vite+、[vite.config.mts](../vite.config.mts)。Workers連携テストは[専用の設定](../server/vitest.workers.config.ts)を使用 |
| 型生成・DBの変更・公開            | Void、[void.config.ts](../void.config.ts)、[void.lock.json](../void.lock.json)                                          |

開発用スキル本体はGitに含めません。Voidのローカルスキルへのリンクは `void init` で作成し、Impeccableなどのスキルは端末ごとに導入します。

## 変更後の確認

```powershell
mise exec -- bun run check
```

Voidで型を生成してから、Vite+で整形・Lint・型を検査し、単体テスト、Workers連携テスト、ビルドを順に実行します。`vp check` 単独で実行するのは静的検査までです。整形を適用するには `mise exec -- bun run format` を使います。

DBの構造や復元処理を変えた場合は、[ローカル復元試験](operations.md#ローカル開発)も実行してください。CIはプルリクエストとmainへのpushで `check` とローカル復元試験を実行します。公開は手動です。

### E2E

実データのある環境では実行しないでください。Playwrightは `127.0.0.1:5173` に起動済みのサーバーがあれば再利用します。接続先がテスト専用のローカルD1であることを確認してください。

```powershell
mise exec -- bun run test:e2e
```

Edgeで2080年と2081年の予約日付に架空のデータを作成し、削除します。画面幅を変えた試験はAndroid実機や本番のCloudflare Accessでの確認とは区別します。

### 画面の性能比較

[比較スクリプト](../scripts/compare-ui.mjs)は、2つの本番ビルドをEdgeで交互に開き、初回JavaScriptのサイズと操作時間を集計します。APIと静的ファイルはPlaywrightがすべてローカルで応答し、既存のサーバーやD1には接続しません。比較元を別のディレクトリでビルドし、静的ファイルのディレクトリを第1引数に渡します。

```powershell
$baseline = Join-Path $env:TEMP ("kiroku-react-" + (New-Guid))
git archive 2c95fee --format=zip -o "$baseline.zip"
Expand-Archive -LiteralPath "$baseline.zip" -DestinationPath $baseline
mise exec -- bun install --cwd $baseline --frozen-lockfile
mise exec -- bun run --cwd $baseline build
mise exec -- bun run build
mise exec -- node scripts/compare-ui.mjs "$baseline/.cloudflare/output/v1/workers/default/assets"
```

第2引数で比較先の静的ファイルのディレクトリ、第3引数で各版の計測回数を指定できます。既定は現在のビルドと20回です。[計測条件と結果](verification.md#preact版のローカル比較)を参照してください。

### ビルドとキャッシュ

通常は `mise exec -- bun run build` を使います。`check` からも同じ `vp run cached-build` を実行します。入力が一致すれば `.cloudflare/output/` だけを復元します。キャッシュがない場合や入力が変わった場合はビルドし、成功した結果を保存します。キャッシュに保存できない場合もビルドは実行し、ビルド自体の失敗はエラーとして扱います。

入力ファイルとViteが報告する環境変数は[Vite+が自動で追跡](https://viteplus.dev/guide/automatic-data-tracking)します。VoidやCloudflareの生成物は入力から除外します。キャッシュの保存先は `node_modules/.vite/task-cache` です。[GitHub Actionsでのキャッシュ共有](https://viteplus.dev/guide/github-actions-cache)は実験段階で、転送にも時間がかかるため利用していません。

強制的に再ビルドするときだけ `mise exec -- bun run build:fresh` を使います。静的検査とテストは毎回実行します。公開時のビルドはVoidに任せます。

## Vite+の更新

[公式の移行手順](https://viteplus.dev/guide/migrate)に従い、現在の依存関係とロックファイルを残した状態で、更新先のCLIを使います。次の例では `1.12.0` を更新先のバージョンに置き換えてください。

```powershell
$version = "1.12.0"
mise exec -- bunx --package "vite-plus@$version" vp help migrate
mise exec -- bunx --package "vite-plus@$version" vp migrate --no-interactive --no-hooks --no-agent --no-editor
mise exec -- bun install --frozen-lockfile
mise exec -- bunx --no-install vp toolchain
mise exec -- bun run check
```

`vp toolchain` の出力と `package.json` の `devDependencies`、`overrides` を照合します。`vite` の別名にはVite+が使う `@voidzero-dev/vite-plus-core` のバージョンを指定します。Vite+本体と同じ番号とは限りません。`vitest` は同梱バージョンに固定します。[ローカルCLIの設定](https://viteplus.dev/guide/local-cli)も参照してください。

テストでは `vite-plus/test` からインポートします。移行後は設定とロックファイルの差分を確認し、テスト専用の環境でE2Eも実行してください。

## 仕様と検証記録

- 画面の方針と見た目は [PRODUCT.md](../PRODUCT.md) と [DESIGN.md](../DESIGN.md)、変更の経緯は [UIの変更記録](ui-refinement.md) にまとめています。
- [要件](requirements.md)と[メモの仕様](notes.md)に機能の範囲を記載しています。添付、Keepからのインポート、AIによる原文編集、自動デプロイは対象外です。
- [公開記録](deployment.md)と[ローカル検証](local-test-results.md)には、それぞれの環境で実行した試験を記録しています。
- [受入表](verification.md)ではAndroid実機、別アカウントの拒否、本番でのAccess期限切れ、DB復旧後の端末との整合性が未確認です。[MCPの検証](mcp-verification.md)には初回のCPU超過と実行時刻の不一致が残っています。
