# v0.5 初期設定・移行・復旧

## リリースの順序

1. レビュー承認後、対象環境のAPI・Jobsの現在版、D1・R2・Queue・DLQの接続先を記録する。入口をメンテナンス状態にし、旧APIの読み書き・Webhook・キュー消費・Cron配信を止め、処理中のリクエストが完了するのを待つ。v0.4 Workerは停止フラグやコード必須条件を知らない。旧・新が同時にリクエストを処理する切替は避ける。
2. 移行履歴が0001〜0003であることを確認する。D1を保護された場所にexportし、可能な環境ではTime Travelの復元点も記録する。R2は証憑のオブジェクトキー、件数、SHA-256と原本を別の権限境界に保全する。バックアップ・実識別子をリポジトリやチケットに入れない。
3. 隔離した検証DBで復元と0004の適用を試し、下記の照合後に対象DBにも適用する。0004はテーブル・ビュー・索引・トリガーの追加で、既存ルールやLINE公開設定の再投入は不要。
4. 会計拠点・科目別の仕訳件数と貸借合計、balances、fund_reservations、未精算advance、会員状態、購入／移動のスナップショットと票、既存連携のgroupId・スコープ・通知トピック、監査・outbox・宛先件数を前後で照合する。PRAGMA foreign_key_check は0行。旧拠点は「区分未設定・利用可」、運営者はまだ0名。
5. 承認済みコミットをmainへ反映する際は自動デプロイが起動する。API、配信側Jobs、Web資産の全てが新しい版になったことを確認する。試験拠点のみで実LINEの署名・同一Provider・グループ名取得・受付・確定・通知・公開範囲を確認し、受付と消費を再開する。

ローカルの再現例。リモートで作業する際は対象の設定ファイル・DB名を事前に照合する。

```sh
npm ci
npm run web:build
npx wrangler d1 migrations apply joint-base-local --local --config wrangler.jsonc
```

ステージングのリリース作業例。今回の検証はローカル環境で実施した。

```sh
npx wrangler d1 migrations list joint-base-staging --remote --config wrangler.staging.jsonc
npx wrangler d1 export joint-base-staging --remote --config wrangler.staging.jsonc --output "$BACKUP_DIR/before-v05.sql"
npx wrangler d1 migrations apply joint-base-staging --remote --config wrangler.staging.jsonc
npx wrangler d1 execute joint-base-staging --remote --config wrangler.staging.jsonc --command "PRAGMA foreign_key_check"
```

## サービス運営者と最初の拠点

開発者が対象環境にLINEログインした後、信頼された運営担当者が本人を別経路で確認し、内部users.id、対応するログインチャネルID、検証済みsubjectを突き合わせる。保護された作業場所に userId、lineChannelId、verifiedSubject の3フィールドを持つJSONを作る。表示名やメールアドレスから権限を推定しない。

```sh
umask 077
node scripts/platform-admin.mjs "$PRIVATE_DIR/identity.json" > "$PRIVATE_DIR/grant.sql"
```

出力をレビューし、対象DBでこの1文を実行する。3項目全てが既存の同じユーザーに一致する必要がある。初期付与・撤回は信頼されたインフラ管理作業として別途記録する。撤回は対象ユーザーの platform_admins 行を除外する。作業ファイルは組織の秘密情報の保管・廃棄手順に従う。

再ログイン後に「サービス運営」で名称と試験／実運用を選択する。発行者本人に拠点別のOWNER会員が作られる。素心庵の運用拠点は独立した「実運用」で発行し、開発用の残高・会員・ルールは移さない。実態に基づく開始残高には既存の開始仕訳と証憑を使用する。承認人数・初期残高等は運営側が決定する。既存拠点の区分をデータから推定しない。

会員管理から発行した招待コードと拠点IDを参加者に個別に渡す。参加申請後にオーナーが承認する。LINE側では対象拠点を選び、連携コードをコピーし、発行者本人が対象グループに送信する。「受付状態を更新」→「グループ名を確認」→拠点・グループの組合せを確認して確定。既存連携は再設定不要で「グループ名を更新」が使える。既定の公開と通知は空。申請通知を使う拠点だけ購入申請・資金移動申請のトピックを選択する。

## 設定変更・費用の確認

| 対象 | 設定と確認 |
|---|---|
| API Worker | RATE_LIMITERにIP当たり240回/60秒の提案値。ローカル/ステージングのnamespace_id案は5101/5102。対象アカウント内の既存ルールとの競合を確認し、本番用namespaceを割り当てる。リミッターはロケーション単位 |
| LINE | LINE_CHANNEL_ID、LINE_CHANNEL_SECRET、LINE_ACCESS_TOKEN、LINE_BOT_DESTINATION、LINE_LIFF_URLを環境別に照合。Messaging APIとLoginが同じProviderであることを確認してLINE_SAME_PROVIDER_LOGIN_CHANNELにLoginチャネルIDを設定。グループ参加許可、Webhook URL、公開LIFF IDも確認 |
| LINE在籍確認 | 管理操作で group summary を取得する。名称を取得できない場合も、別のgroup member countの成功によって在籍確認できた場合だけ短縮IDを使って確定できる。LINE API障害、トークン不正、退出の場合は確定を保留する |
| Jobs Worker | workers_dev=false、preview_urls=false。APIのLIFF/Webhookの公開経路は継続。Cronは5分、Queue consumerのmax_retriesは6、DLQの設定を維持。APIとJobsのDB・R2接続先を照合 |
| 証憑 | 1ファイル5 MiB。EVIDENCE_MAX_BYTES、EVIDENCE_MAX_FILES、EVIDENCE_HOURLY は拠点ごとのバイト・件数・1時間の新規件数。未設定時は1 GiB・10,000件・100件/時。STAGINGとFINALを集計し、同一キーの再送は追加計上しない。0は新規受付停止 |
| 発行・返信 | 拠点発行は運営者ごと10件/時。コード発行は拠点・発行者ごと10件/10分、コードの有効期限は10分。署名済み対象Webhookはグループ×送信者20件/直近60秒、各グループと送信者それぞれ60件/暦分、全体300件/直近60秒。実際の利用規模で調整する技術値 |

Cloudflareの対象アカウントでBillingのBillable Usageと各製品の使用量を確認する。Workersはリクエスト数・CPU、D1は読み書き行数・保存量、R2は保存量・操作数、Queuesは操作数・バックログ・DLQを観測する。契約で利用可能なら予算通知・受信先を設定し、通知の到達を確認する。LINE Official Account ManagerとMessaging APIの月間枠・消費量を確認する。返信とpushの課金区分は異なる。予算通知やアプリ内制限を請求のハード上限にはできない。クォータ超過で拒否した要求の処理にも負荷は生じる。

[Cloudflare rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) · [使用量と予算通知](https://developers.cloudflare.com/changelog/product/queues/) · [LINEグループAPI](https://developers.line.biz/en/docs/messaging-api/group-chats/) · [LINEの料金と枠](https://developers.line.biz/en/docs/messaging-api/pricing/)

## 停止と復旧

単一拠点の異常時はサービス運営画面で対象名を確認して停止する。会計閲覧・変更、CSV、証憑、参加、グループの更新、会計BOT・配送が停止する。停止前の未配送は取消扱いとし、再開しても復活させない。送信時点で既にLINEに受理されたメッセージは取り消せない。連携設定・権限・仕訳・監査は保持する。原因と配送記録を照合し、必要な案内は新しい許可のもとで行う。

全体障害では先に入口・配信を止めて現DBとR2を保全する。書込み再開前なら隔離されたバックアップ復元先へ切り替えられる。再開後の仕訳・承認・監査・送信済みイベントがある場合は、復元先で差分を突き合わせ、二重記帳・二重送信が生じないことを確認してから切り替える。旧Workerによる連携・参加の迂回を防ぐため、v0.4を起動してそのまま運営再開する手順は採用しない。D1データを巻き戻す場合は発行済みコード・セッション・停止・解除・配送取消の再失効も確認する。修正版への前進移行を優先する。

[Cloudflare D1の復元点](https://developers.cloudflare.com/d1/reference/time-travel/)
