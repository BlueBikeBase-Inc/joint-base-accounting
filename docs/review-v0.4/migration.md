# D1の移行と復旧
対象は 0001.sql と 0002_line_portal.sql を適用済みの拠点DB。0003_transfers.sql はスキーマの追加のみ。旧テーブルの置換、初期会員・勘定・公開ルールの投入は行わない。実装のローカル検証では空のD1に3本を順に適用し、別の試験では既存の購入予約・公開設定等を含むSQLiteに0003だけを適用して値の一致を確認した。

1. レビュー中は作業ブランチを使用する。main更新がAPI・Jobs双方の自動デプロイを起動するため、以下のリモート操作はリリース時に行う。対象DB名と設定ファイル、両Workerが同一DBに接続することを確認する。wrangler.jsoncのゼロ埋めIDはローカル用。
2. 書き込みを一時停止して移行直前のD1エクスポートを保護された場所へ保存する。移行履歴に0001・0002があり、未適用は0003だけであることを確認する。既存仕訳・明細・購入予約・未精算立替・監査・outbox・グループ設定の件数、資金勘定別の帳簿・予約・未精算額、外部キー検査結果を控える。
3. ステージングで下記の順に実行し、別の検証DBへのバックアップ復元と照合を済ませる。本番のDB名と設定は本番のデプロイ設定で特定する。
4. 本番も移行履歴とバックアップを確認して0003を先に適用する。移行後、件数・金額・公開設定の一致と PRAGMA foreign_key_check の結果が空であることを確認する。新ビューでの予約合計と旧予約合計が一致し、移動ルール・申請は0件であることを確認する。
5. レビュー承認後にmainを更新し、新API・Jobsの両方の稼働版を確認する。旧APIは移動予約を表示できないため、全インスタンスの切替前に移動ルールを設定しない。既存機能、権限拒否、グループ非公開、通知を確認して書き込みを再開する。運営者が移動元別にルールを設定して初めて申請できる。

ステージングのコマンド例（レビュー中は未実行）。

```sh
npx wrangler d1 migrations list joint-base-staging --remote --config wrangler.staging.jsonc
npx wrangler d1 export joint-base-staging --remote --config wrangler.staging.jsonc --output "$BACKUP_DIR/before-v04.sql"
npx wrangler d1 migrations apply joint-base-staging --remote --config wrangler.staging.jsonc
npx wrangler d1 execute joint-base-staging --remote --config wrangler.staging.jsonc --command "PRAGMA foreign_key_check"
```

復旧ではまず更新とキュー消費を止める。0003の適用後も新規業務書き込み前なら、旧Workerを稼働させたまま追加テーブルを残せる。移動の利用開始後は旧画面の残高表示だけで運用を再開しない。新DBを保全し、予約・記帳・未送信イベントを確認して修正版を前進適用する。DB復元が必要なら退避先でバックアップを復元し、移行後の正当な仕訳・監査・通知配送記録を突き合わせてから切り替える。移行前DBへの巻き戻しだけでは移行後の取引が失われる。証憑のR2オブジェクトも保持する。

[Cloudflare D1 の移行](https://developers.cloudflare.com/d1/reference/migrations/) · [Wrangler D1 コマンド](https://developers.cloudflare.com/d1/wrangler-commands/)
