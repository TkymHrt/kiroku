# きろく

きろくはMarkdownで日記を書けるひとり用のアプリです。AndroidのChromeを優先し、PCのChromeにも対応します。

[きろくを開く](https://kiroku.tkymhrt.dpdns.org/) · [保存に困ったとき](docs/error-recovery.md)

画面・API・MCPへのアクセスはCloudflare Accessで本人だけに制限しています。

## できること

- 日記は日本時間の日付ごとに記録します。一覧から日付を選び、入力補助やプレビューを使って書けます。日付をまたいでも編集中の日記は切り替わりません。
- 日記とは別に複数のメモを作れます。タイトルは任意です。チェックリストや本文検索を使ったり、メモを固定したり、しまったりできます。
- 本文は端末に保存し、サーバーに自動で同期します。画面で両方の保存状況を確認でき、競合したときは自分で内容を選べます。
- ゴミ箱からの復元や確認後の完全削除、本文のコピー、Markdownでの保存、JSONでの一括出力ができます。
- ChatGPTからMCP経由で一覧の表示、部分一致検索、原文の取得ができます。日ごとの要約は原文とは別に保存します。

旧URL（workers.dev）の下書きは新しいURLに自動で移りません。移動前に旧URLで「保存済み」を確認するか、コピーやMarkdown保存で本文を退避してください。

## ローカル起動

```powershell
mise install
mise exec -- bun install --frozen-lockfile
mise exec -- bunx void db migrate
mise exec -- bun run dev
```

通常は <http://127.0.0.1:5173/> を開きます。開発モードではループバック接続に限り認証を省略します。開発サーバーを外部に公開しないでください。

## 関連文書

- [開発と検証](docs/development.md) · [要件](docs/requirements.md) · [設計](docs/architecture.md)
- [公開・バックアップ・復旧](docs/operations.md) · [MCPの接続と運用](docs/mcp-operations.md)
- [確認済みの範囲と未確認の項目](docs/verification.md) · [MCPの検証結果](docs/mcp-verification.md)
