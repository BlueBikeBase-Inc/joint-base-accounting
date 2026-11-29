# 連携管理・セキュリティ・API
1. アクティブなオーナーが対象グループで /help を送る。署名付きのuserId/groupIdから、その本人のWeb画面に10分間だけ候補を表示する。未連携グループへの会計応答は発生しない。
2. ログイン済みWeb「LINEグループ連携」で候補を選ぶ。サーバーが同一オーナーの観測、所属、重複連携を再検査する。1グループの有効な拠点は1件。複数グループを同じ拠点へ連携可能。連携レコードと空の公開・通知設定を同一バッチで保存。
3. 公開区分と通知対象は独立。オーナーがWebで明示選択する。変更は版付き。解除者・日時を旧行に残す。再連携は新しい連携IDを発行。BOT退出は送受信を停止させる。登録・解除の操作はWebのオーナーに限定。
4. WEBHOOKは原文バイトのHMAC-SHA256検証後にJSONを解析。bot宛先を確認し、webhookEventIdに対する一意制約で受付。groupId・userIdの組み合わせにつき60秒に20コマンドを技術的初期値とした。超過はLIMITEDとして記録。欠落userId、未承認、停止、閲覧範囲未確定の閲覧会員、別拠点は非公開。
5. 公開時は拠点・有効連携・対象者・公開項目をQueryと送信直前の監査バッチで再確認。LINEへの送信後のメッセージは設定解除で回収できない。外部送信とD1は単一トランザクションにできず、最終確認直後の設定変更との競合は残る。
6. ディープリンクは画面名・opaque連携ID・任意の通知参照ID。URLにはLINEユーザーID、グループID、金額、証憑キー、セッション情報を含めない。リンク自体に権限はなく、APIはログイン、現在の所属、連携、業務リソースの所有拠点を検査する。通知リンクから購入を開く場合は購入詳細APIで再検査する。
## HTTP契約
変更系の共通ヘッダーはContent-Type: application/json、X-Workspace-Id、Idempotency-Key、同一オリジンのOrigin。actorはセッションから決定する。
|メソッド・パス|入力／出力・条件|
|---|---|
|POST /api/webhooks/line|X-Line-Signature＋原文。署名・destination不正403、形式不正400、認証済み空イベント200。非公開・重複・未対応は情報を返さず終了|
|GET /api/line-group-candidates|オーナー本人の直近観測。Webで候補を確認|
|GET /api/line-groups|拠点内の有効・解除済み連携、設定、版、承認者・解除者、退出状態。オーナー限定|
|POST /api/line-groups|groupId。有効な観測が必要。id/versionを返す|
|POST /api/line-groups/:id/group-policy|expectedVersion、scopes配列(balance/monthly/recent/pending)、topics配列。空配列で公開・通知停止|
|POST /api/line-groups/:id/unbind|expectedVersion。権限または観測不足403、版競合409。同じキーの同一再送は同一結果|
|GET /api/portal/:binding?notice=…|セッション必須。現在有効な連携と所属からworkspaceを復元。通知参照付きは当該連携・拠点の配信行を確認|
|GET /api/summary/:kind|4区分の共通Query。monthlyのmonthはYYYY-MM、既定は当月JST。GET /api/dashboardも共通残高計算を利用|
## 追加テーブル
line_group_bindingsは連携1世代1行、部分一意索引で有効なgroupIdを一意化。line_group_policiesは連携ごとにscopes・topicsを持つ。line_webhook_eventsは受信ID、処理試行、レート用ハッシュ、受信時刻、結果、相関ID。line_group_observationsは署名付きの本人・グループ観測、line_group_departuresはイベント発生時刻に基づく退出の最大時刻。line_group_deliveriesは(event,binding)一意、push retry key・状態を保持する。旧processed_eventsのLINE受信IDも再処理から除外する。
