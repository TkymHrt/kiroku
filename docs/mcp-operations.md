# 読み取り専用MCPの接続と運用

接続先と認証設定は2026-10-21時点の記録。公開は [mcp-deployment.md](mcp-deployment.md)、ChatGPT接続の経過は [mcp-chatgpt-production.md](mcp-chatgpt-production.md)、実証範囲は [mcp-verification.md](mcp-verification.md) を参照する。

## 本番の接続先

MCP URLは `https://kiroku.tkymhrt.dpdns.org/mcp`、認証はOAuth/DCR。path別Accessアプリkiroku-mcpと既存Worker全体のkirokuを併用する。audienceは別で、ブラウザJWTをMCP用に流用しない。旧workers.devのMCPはorigin不一致で拒否する。

401のWWW-Authenticateにあるresource_metadataから接続情報を検出する。確認時のmetadataは `/.well-known/cloudflare-access-protected-resource/mcp`、issuerは `https://tkymhrt.cloudflareaccess.com`。パスを決め打ちせず、実際の401ヘッダーを使う。

## 認証と公開設定

既存のACCESS_TEAM_DOMAIN・ACCESS_AUD・ACCESS_EMAIL、本人限定policy、ブラウザAPIのCSRFを維持し、次をVoidのserver secretsへ追加する。

| キー              | 内容                                                        |
| ----------------- | ----------------------------------------------------------- |
| MCP_ORIGIN        | パス・末尾スラッシュを含まない正規HTTPS origin              |
| MCP_ACCESS_AUD    | MCP専用Access audience                                      |
| MCP_CURSOR_SECRET | 専用の暗号学的乱数32bytes以上。他サービスの秘密を流用しない |

値は引数・Git・ログに出さず、Void secret putへの標準入力かプロジェクト外の一時ファイルから登録する。secret listで名前を確認し、対話確認のあるsyncを終了コードだけで成功扱いしない。手動deployは [既存手順](operations.md#手動公開) に従う。

Accessは本人メール1件のAllow + Cloudflare IdP Require、Managed OAuthを使う。DCRのallowed_urisはChatGPT登録画面の実際のコールバックと照合する。確認時は `https://chatgpt.com/connector/oauth/…` で、従来の `https://chatgpt.com/connector_platform_oauth_redirect` だけを前提にしない。本番ではChatGPTの現行/従来コールバックに限定し、Inspector用loopbackを一時許可した場合は終了後に戻す。

access tokenは15分、grantは168時間。更新tokenがあってもgrant期限後は本人の再認証が必要になる。認証エラーでは日記や未同期下書きを消さずに再接続する。

AccessがBearerを検証・消費し、Workerへ署名済みCf-Access-Jwt-Assertionを渡す。Workerはこれを照合し、Sec-Fetch-Site付きのブラウザ要求と正規origin以外を拒否する。metadataの到達性とAccessアプリの適用順は対象環境で確認し、本人限定policyを緩めて通さない。Paidや追加API課金は有効にしない。

## ChatGPTへの登録

Edgeで「プラグイン」→「追加」→「カスタムMCPサーバーを追加」から、名前・用途・MCP URL・OAuthを設定する。OAuth検出後に認可/token/登録URL・issuer・resourceが自分のCloudflare設定で、DCRが選択されていることを確認する。

接続済みの場合はプラグイン「きろく」の管理画面で「ツールを更新」を実行する。

本人認証後、`list_diaries`・`search_diaries`・`get_diary` の3件がすべて読み取り専用と表示されることを確認する。架空データで一覧、検索、原文取得を試す。長文は同じ日付と `nextCursor` で続きの原文を取得し、`complete=true` まで連結する。途中で日記が変わった場合は先頭から取得し直す。

起動済みのloopback開発環境ではInspectorも使える。

```powershell
mise exec -- bunx @modelcontextprotocol/inspector --cli http://127.0.0.1:5173/mcp --method tools/list --strict
```

## 取得上限と復旧

日次上限は500 tool calls・20検索・原文予約2,000,000bytes。get_diaryは1回12,000bytesを先に予約し、端数・失敗も消費する。一覧366日・検索31日までとし、全件取得を繰り返さない。

利用量の記録でD1を更新するため、バックアップ中はMCPも停止する。[SQLの保管と復旧](operations.md#障害復旧)と[容量確認の目安](operations.md#無料枠の確認)は運用手順を参照する。復旧後は書き込み再開前にepochを回転し、分割取得は先頭からやり直す。
