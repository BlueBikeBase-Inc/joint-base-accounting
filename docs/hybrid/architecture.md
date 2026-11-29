# 共同拠点会計システム v0.2　LINEハイブリッド設計
基準は v0.1 全19章と本改訂。第2〜4・8〜12・15〜19章のLINE操作面には本改訂を適用する。第5〜7・13〜14章の会計不変条件、申請状態、原本管理と原子性を引き継ぐ。構成図・データフロー図・シーケンス図・ER図は同ディレクトリのSVGと、改訂版PDFに収録。
## インターフェースと責任
|入力|認証|利用する機能|出力・書込み|
|---|---|---|---|
|LINE BOT|原文署名、destination、会員照合|Command Registry、グループ公開判定、共同Query Service|許可済み要約・Flex・画面リンク。運用データは受付、観測、退出記録、参照監査のみ|
|Web API|LINE verifyとセッション、Origin、拠点の所属|同じQueryと既存Command、オーナーのグループ管理|D1の原子的な変更、非公開証憑、詳細参照|
|Event Consumer|Queue binding|outboxの既存イベントから通知宛先と現行設定を照合|Messaging API、配信結果。加入・売上・不一致等をグループ通知可能|
|Scheduled Job|Cron binding|未配信outboxのdispatch、証憑清掃|Queue送信と送信状態。会計取消・訂正は行わない|
## BOTコマンド契約
|コマンド|グループに表示できる項目|リンク先|
|---|---|---|
|/help|利用できる8コマンド|ホーム|
|/残高|資金勘定ごとの帳簿残高・予約・使用可能額。表示は8勘定まで|残高|
|/収支|日本時間の当月の収益と費用。立替精算は費用に重複計上しない|月次|
|/履歴|直近5仕訳の日付と仕訳額|取引履歴|
|/承認待ち|件数・賛同票数・必要票数の集計|購入申請・投票|
|/購入申請|リンク|新規申請フォーム|
|/売上登録|リンク|売上を選択した入金フォーム|
|/会計|リンク|会計ホーム|
どの自由記述欄もFlexに渡さない。グループに所属しているだけの利用者には返信しない。照合済みで権限のある会員にも、該当区分の公開設定がなければ金額・件数を除いた起動ボタンだけを返す。1対1トーク・room・非テキスト・未登録コマンドは初期対象外。
## 共通契約とコードの配置
|ディレクトリ|責任|
|---|---|
|apps/line-bot/src|index.tsがWebhook controller。registry.tsが完全一致パーサーと登録表。presenter.tsが公開DTOの許可項目からFlexを生成|
|apps/api/src、apps/web|Web認証・API、PC/LIFF共通の日本語UI、URLの目的画面への遷移と再認可|
|packages/contracts|ActorContext・WorkspaceContext・RequestContext・CorrelationId・QueryResult・CommandResult、認証/認可/検証/監査/ログ/冪等性の境界型、エラー変換・リンク生成|
|packages/identity、portal|セッション/LINE署名検証、会員資格、グループ観測・受付・公開判定・監査。LINE原文は業務Domainに渡さない|
|packages/queries|Web/BOT共通の残高・月間収支・履歴・承認待ち。DB条件に拠点と認可を組み込み、確定済み仕訳から計算|
|packages/group-admin、workflows|オーナー操作の書込み計画。既存の原子的commit、expectedVersion、Idempotency-Key、監査を利用|
|packages/notification、apps/jobs|通知投影とPush。scheduledとqueueは別エントリポイント。API WorkerにBOT入口を同居させ、会計Commandへの依存を構造テストで禁止|
認証入力はAdapter固有。認証済みのworkspace/memberと再確認条件をQueryに渡す。Webの変更は従来のサーバー由来Actorとcommand keyで処理する。Webhook受信時に相関IDを生成し、受付ログと参照監査を同一IDで結ぶ。返信本文、replyToken、IDトークンはログへ保存しない。
