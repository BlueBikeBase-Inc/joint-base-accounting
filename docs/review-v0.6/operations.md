# 移行・利用開始・復旧

## ローカルで再現する

Node 24.22以降とChromiumを準備する。CHROMIUM_PATHには実行可能ファイルを指定する。スクリーンショット内のデータはテストが生成する。

```sh
npm ci
npm run lint
npm run typecheck
CHROMIUM_PATH=/usr/bin/chromium CAPTURE_V06=1 npm test
npx wrangler d1 migrations apply joint-base-local --local --config wrangler.jsonc
npx wrangler d1 execute joint-base-local --local --config wrangler.jsonc --command 'PRAGMA foreign_key_check'
```

レビュー用Bundleはv0.5を含むリポジトリで復元する。

```sh
git bundle verify /path/to/joint-base-accounting-v0.6.bundle
git fetch /path/to/joint-base-accounting-v0.6.bundle refs/heads/feature/v0.6-group-onboarding:refs/heads/review-v06
git switch review-v06
```

## 承認後の切替

1. APIとJobsの現行リビジョン、D1のID、R2バケットとQueue/DLQ、デプロイトリガーを記録する。旧版は同一グループで単一の会計を解決する。複数会計が入ったDBに旧版を接続すると別会計を選択するおそれがあるため、両版の混在を避ける。
2. メンテナンス画面に切り替え、API書き込み、Webhook受付、Cron・キューの消費を停止し処理中の要求を待つ。自動デプロイとDB移行の順序を調整する。格納先を照合してD1をexportし、利用可能ならTime Travel復元点を控える。証憑原本・ハッシュ・オブジェクトキーを保全する。環境別のexport例は [v0.5の運用手順](../review-v0.5/operations.md) に記載。
3. 下記SQLで曖昧な既存関連を抽出する。結果があれば対象の管理者が正しい親を決定するまで停止する。会計を分けるか、正規の解除操作で旧関連を終了して履歴を残すかを個別判断する。自動的な統合・削除は行わない。0005の先頭の一意索引作成も同じ条件で失敗する。
4. バックアップを独立したDBに復元し、0005のみ適用。全既存テーブルの行、balances、fund_reservations、会員と証憑リンク、未配信Outbox、公開範囲、貸借の金額を前後で照合する。外部キー検査0行・孤立証憑0件を確認。確認後、対象環境に同じ移行を適用する。
5. API・Jobs・Webを同じv0.6コミットにそろえる。最初は導入枠ゼロ。サービス運営者がワークスペース数・グループ数・グループ別会計数・会員枠を契約に合わせて入力する。運営画面からの単独旧拠点発行はv0.5互換の管理経路で、グループ導入の利用枠とは別に監督する。
6. 開発者の内部IDと検証済みログインを別経路で照合したうえで、試験拠点の作成申請を一件許可する。初期状態では運営者登録済みの申請者に限る。代表者モードを開く場合も会計ごとに明示許可が必要。試験データから本番に開始残高を持ち込まない。
7. 実LINEのグループで招待、本人確認、公開可否、参加、閲覧・運営の承認を確認する。キュー再開後に重複・別拠点配信・DLQと保留件数を照合して受付を再開する。

```sql
SELECT w,count(*) active_parents FROM line_group_bindings
 WHERE ended_at IS NULL GROUP BY w HAVING count(*)>1;
SELECT g,w,id,approved_at FROM line_group_bindings
 WHERE ended_at IS NULL ORDER BY w,approved_at;
PRAGMA foreign_key_check;
SELECT * FROM balances ORDER BY w,account;
SELECT * FROM fund_reservations ORDER BY w,account;
```

## 設定と容量

v0.6で新しい環境変数、外部シークレット、Cloudflareバインディングを追加していない。既存のLINE_CHANNEL_ID、LINE_SAME_PROVIDER_LOGIN_CHANNEL、LINE_CHANNEL_SECRET、LINE_ACCESS_TOKEN、LINE_BOT_DESTINATION、LINE_LIFF_URL、WebのliffIdを環境別に照合する。LoginとMessagingを同一Providerに置き、グループ参加・Webhookを有効化する。実在の値はレビュー資料に含めない。

新規枠の初期値は全て0。グループ別の設定可能上限10はBOTの選択肢と三つの案内操作を一画面に収めるための表示上限。10分あたりの確認文発行は利用者10件・全体300件。署名済みWebhookの送信者・グループ・全体の既存レート制限、Edge Rate Limiter、証憑のサイズ・件数・時間枠を併用する。個別通知はオーナーの有効な通知紐付けが前提。運用開始時にLINEの月間送信枠、Billing、Queue滞留、D1/R2利用量とアラート宛先を運営者が確認する。通知の予算に達しそうな場合は対象トピックを無効化し、配信ワーカーの停止・再開を管理する。

## 障害時の復旧

- 利用者にはメンテナンスを案内し、API・BOT・Jobsをまとめて止める。障害点と時刻を記録し、復旧前のDB・R2・DLQを別に保全する。新規発行だけを止める場合は運営画面で枠をゼロにできる。
- 新版で書き込みがなければ、独立DBに移行直前のexportを復元し、照合後にv0.5 API、Jobs、Webと一緒に切り戻す。索引だけを旧版に戻す手順では復旧できない。
- 新版で書き込みがある場合は復元時刻以降の仕訳・会員・許可・証憑・配送を抽出し、差分を保全する。v0.6のまま修正して復旧することを優先する。切戻しが必要なら運営者が再入力・照合する対象を承認する。複数会計を含む関連を旧版へ自動変換しない。
- DBとR2の参照、復旧点以降の監査、外部で受理済みのLINE送信と再送キーを突合してからキューを再開する。既送信メッセージはDB復元では撤回できない。稼働確認後、再開時刻・復旧対象件数を記録する。
