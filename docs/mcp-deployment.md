# MCP本番公開

## 2026-12-28 読み取り専用への移行

旧要約表に依存しないJSON形式版4を先に公開した。MCPを一時停止したWorker `0a4c9025-a72d-49a7-a44d-5a726d5d41ea` ではDBのmigrationを保留した。本人認証と日記・メモの保存処理は維持した。

公式D1のSQL出力と、旧要約・履歴を日付付きで抽出したJSONを開発PCの `%LOCALAPPDATA%\Kiroku\Backups\20261228-before-mcp-cleanup` にWindows DPAPI CurrentUserで保管した。今回のファイルはバイナリ形式で、同じフォルダーの復号手順を使う。平文ファイルは作成していない。復号したSQLをメモリ上の空SQLiteに読み込み、本番全表の行数と行単位のSHA-256を照合した。復元先で削除の予行も行い、対象外の全表の一致を確認した。

Voidで `20261227151720_messy_paper_doll.sql` を本番D1に適用した。要約・履歴・要約専用receiptの3表だけを削除し、migrationは全5件適用済み。日記・メモ・それぞれのreceipt・app_meta・MCP利用量の6表が移行前と一致し、外部キー検査も成功した。復旧による巻き戻しはなく、epochは変更していない。架空データによる[実一時D1の復元試験](mcp-retirement-remote-proof.json)と本番の照合は別に実施した。

MCPを再開したWorker `958fa58f-5f33-47a9-8d9a-d3e422a54802` のreadinessを独自ドメインとworkers.devで確認した。両方で本人sessionとHTML、JS/CSS各5ファイルのSHA-256・キャッシュ・保護ヘッダー、匿名9経路の拒否を確認した。独自ドメインのJSON出力は200、形式版4、先頭の日記に `aiSummary` なし。MCPは匿名401。MCP専用の本人認証と公式SDKでinitialize・ping・tools/listを確認し、一覧・原文取得・検索だけが読み取り専用で公開された。旧2ツールの直接呼び出しは両方とも `-32602 Unknown tool`。

ChatGPT側の「きろくの日次要約」は本人が停止済み。

## 2026-10-21 初回公開

2026-10-21 JST、初回CPU超過の制約を報告した後、本人指示で既存Worker/D1へ公開した。Paid・追加API課金は有効にしていない。操作手順は [MCP運用](mcp-operations.md)、負荷の判定は [MCP検証](mcp-verification.md) を参照する。

| 対象       | 公開時の状態                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------- |
| 画面 / MCP | [きろく](https://kiroku.tkymhrt.dpdns.org/) / 同originの `/mcp`、OAuth/DCR                          |
| Worker     | kiroku、version 1c1a39a7-cbed-4f35-a142-89b8d981ba49                                                |
| D1         | kiroku-db、migration 20261020145658_abnormal_northstar.sql適用、全3件applied                        |
| Access     | kiroku-mcp、application c28b8ff3-073a-4df4-888e-8eb846699eec。本人1件Allow + Cloudflare IdP Require |

既存Worker全体のpolicyは維持し、MCPのDCR redirectだけChatGPTの現行/従来コールバックへ限定した。localhost/loopbackは無効。session168時間も照合した。

### 公開前の退避・適用

公式D1 exportのSQL 95,147bytesをメモリ上のSQLiteで検査し、ライブD1の全表digestと一致した。ディスク暗号化状態を読めなかったため、平文SQLを保存せずWindows DPAPI CurrentUserで暗号化し、復号後も元bytesと照合した。

保存先は `C:/Users/TkymHrt/AppData/Local/Kiroku/Backups/diary-20261021-before-mcp.sql.dpapi`。隣の `diary-20261021-before-mcp.sql.manifest.json` に照合結果を保存した。Base64のDPAPI保護bytesで、同じWindowsユーザーのProtectedData.Unprotect(..., CurrentUser)を使う。端末/プロファイル喪失をまたぐ可搬バックアップではない。復元は [新しい空DBへの手順](operations.md#障害復旧) に従う。

MCP_ORIGIN・MCP_ACCESS_AUD・MCP_CURSOR_SECRETをVoidのstdinから登録し、secret名6件を確認した。専用乱数鍵を使い、既存認証secretは維持した。短期本人JWTをdeployプロセスだけへ渡し、通常staged deployのbuild・migration・readiness・activation・route更新が成功した。

独自ドメインrouteをvoid.config.tsへ明示し、Voidがlockを更新した。Worker/DB identity、workers.dev維持、preview無効、観測ログ無効を維持した。

### 公開後の確認

[確認JSON](mcp-production-proof.json)の28項目で次を確認した。

- 独自ドメイン/旧URLそれぞれ匿名8経路302。MCP匿名401、resource/認可サーバーmetadata200。
- 本人JWTでHTML・session・一覧・JSON出力200、8ヘッダー、旧URLのsession200。
- APIのCSRFなしPOST403。MCPの不正Origin・Sec-Fetch-Site・別origin403、query400、GET405。
- 本番専用audienceと公式SDKでinitialize・tools/list・ping。5ツール中読取4つ。
- 既存Access policyと本文/操作receipt/app_metaの全行digestは公開前と一致。epoch不変。

[認証画像](mcp-production-auth-proof.jpg)も保存した。この公開作業では実日記への要約書込・実本文送信・実データE2Eは行っていない。後続の本人承認による [ChatGPT接続試験](mcp-chatgpt-production.md) とは区別する。

公開前は型・Lint・整形・buildが成功。機能コードは前回check（単体110件・Workers6件）成功時から変更していない。全文負荷・DB復元を本番で再実行していない。
