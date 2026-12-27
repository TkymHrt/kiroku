<!--injected-by-void-v1.1.11-->

## Void

- This project uses [Void](https://void.cloud), a full-stack Vite framework for Cloudflare Workers with file-based API routing, server-rendered pages, and typed backend services.
- Use Void's CLI and typed APIs. Before working with Void, read the relevant Markdown docs in `node_modules/void/docs/`; start with `guide/quickstart.md` for setup and `reference/cli.md` for commands.

<!--/injected-by-void-->

## プロジェクトと参照先

きろくは本人ひとり向けの日付別Markdown日記。Android Chrome優先、PC Chrome対応。画面は `src/`、ブラウザAPIは `routes/api/`、MCPは `routes/mcp.ts`、永続化・認証・検証は `server/`。

| 作業                           | 参照先                                                               |
| ------------------------------ | -------------------------------------------------------------------- |
| 初回起動・検証・依存関係の更新 | README.md、docs/development.md                                       |
| 機能・範囲                     | docs/requirements.md                                                 |
| API・同期・DB                  | docs/architecture.md、src/lib/types.ts、db/schema.ts、db/migrations/ |
| UI・復旧導線                   | PRODUCT.md、DESIGN.md、docs/error-recovery.md                        |
| 公開・認証・バックアップ・復旧 | docs/operations.md、MCPはdocs/mcp-operations.md                      |
| 受入・実証範囲                 | docs/verification.md、docs/mcp-verification.md                       |

## 開発と検証

Windowsでは内部ツールも含めて `mise.toml` のNode・Bun・Pythonを使う。初回は `mise install` の後に `mise exec -- bun install --frozen-lockfile` を実行する。以下のコマンドにも `mise exec --` を付ける。

- 開発・検証・ビルドにはプロジェクト内のVite+を使う。設定は `vite.config.mts` に集約し、Workers連携だけ `server/vitest.workers.config.ts` を使う。テストのインポート元は `vite-plus/test` に統一する。
- Vite+の更新には更新先のCLIで `vp migrate` を使う。`vp toolchain` で確認したcoreとVitestのバージョンに、`devDependencies` と `overrides` の `vite` エイリアスと `vitest` を揃える。Vite+本体の番号からcoreの番号を推測しない。
- 変更後は `bun run check` でVoidの型生成、Lint・整形・型検査、単体・Workers連携テスト、ビルドを実行する。`vp check` 単独は静的検査のみ。整形の適用は `bun run format`、個別のコマンドは `package.json` を参照する。
- 反復ビルドには `bun run build`、強制再ビルドが必要なときだけ `bun run build:fresh` を使う。`check` でもビルドだけをキャッシュし、静的検査とテストは毎回実行する。生成物を入力から除き、`.cloudflare/output/` だけを復元する。公開時のビルドはVoidに任せる。
- E2Eは `bun run test:e2e` で別に実行する。`127.0.0.1:5173` の既存サーバーを再利用し、2080年と2081年の予約日付にデータを作成・削除する。実データのある環境では実行しない。Edgeのローカル試験をAndroid実機や本番Accessでの確認として扱わない。
- DB構造・復元変更時は `python scripts/backup_restore.py self-test --report test-results/local-backup-proof.json`。実D1試験は運用手順に従い、架空データの一時DBだけを使う。
- CIはPR/main pushでcheckとローカル復元を実行する。自動デプロイ・常設クラウド検証・有料化は対象外。
- `.void/`・`.void-wrangler.jsonc`・`.wrangler/`・`.cloudflare/`・`dist/` は生成物なので直接編集しない。型生成は `prepare` または `typecheck`、設定とリソースの識別子は `void.config.ts` と `void.lock.json` で管理する。開発用スキル本体はGitに含めない。

## 本文と運用の条件

- 記録日はAsia/TokyoのYYYY-MM-DD、時刻はUTC。日付をまたいでも編集中の対象日を自動変更しない。
- 端末保存とD1保存を区別する。認証切れ・競合・保存失敗でも本文と未同期下書き、コピー・Markdown退避を保持する。競合は自動上書きしない。
- mutationId・期待version・epoch・absenceTokenを維持し、送信前に固定した操作を再送時に変えない。receiptを期限削除せず、変更と同一batchにする。server/database.tsのprimary優先照合を維持する。
- MCPは日記の一覧・検索・原文取得に限定し、本人認証・取得上限・分割取得時の整合性を維持する。旧要約は移行前の暗号化バックアップで保全し、現行DBとJSON出力には含めない。
- 認証省略は開発モードのloopbackだけ。開発サーバーを外部公開しない。公開設定不足は拒否し、WorkerのJWT/本人照合を省略しない。実本文・認証情報をURL・ログ・診断コピー・Gitへ含めない。
- Markdownソースを本文の正とし、プレビューから再生成しない。生HTMLを実行せず、外部画像を自動取得しない。
- migrationはVoidで生成し、SQLをレビューする。破壊的なDB変更の前にSQLバックアップを取得し、開発PCの暗号化ストレージに直近3世代を保管する。復元試験で本番を上書きしない。DB復旧後は書き込みを再開する前に `database_epoch` を回転する。対象の確認・退避・復旧は運用手順に従う。
