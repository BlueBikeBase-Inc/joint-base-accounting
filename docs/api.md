# API 契約（実装済み）
全て同一オリジン。変更系はOriginを照合、JSONを検証する。会員業務にはセッションCookie、X-Workspace-Id、変更時のIdempotency-Keyを送る。本人と実行者はサーバー決定。エラーは error.code/message/details/requestId を返す。通常の書込成功は id/version。ルール未設定は409 POLICY_UNCONFIGURED。証憑原本アップロードはバイナリ、閲覧はattachment。Webhookは生の本文のHMACを照合する。auth/line はトークン交換、Webhooksは提供元イベントIDが重複排除単位。
|メソッドとパス（接頭辞 /api）|入力・結果|
|---|---|
|POST /auth/line、GET /me|idToken → HttpOnly/Secure/SameSite Cookie。meは本人IDと所属|
|POST /members/join|空オブジェクト。初期状態はPENDING。再送時に最初の結果を返す|
|GET /members、POST /members/:id/approve・suspend・reject・leave・role|オーナー限定。expectedVersion、承認・権限変更時はrole|
|GET/POST /policy|オーナー限定。変更はpolicy、expectedVersion。初回0、次版は直前版+1|
|POST /purchases|item,quantity,store,purpose,estimate。PENDINGで申請し名簿・閾値・ルール版を保存|
|GET /purchases、GET /purchases/:id|状態、版、票数・必要票数・取消理由|
|POST /purchases/:id/vote|decision YES/NO, comment（任意）, expectedVersion。予約未成立でも投票は保存|
|POST /purchases/:id/cancel|reason,note,expectedVersion。OTHERには補足必須|
|POST /purchases/:id/complete|actualAmount,paymentAccountId,paymentMethod（DIRECT/ADVANCE）,occurredAt,evidenceIds,expectedVersion。費用勘定はルールから選ぶ|
|POST /purchases/:id/exception|既払いの事実をactualAmount,occurredAt,reasonで記録。要確認で保存。例外仕訳確定は保留|
|POST /incomes、POST /openings|共通でamount,paymentAccountId,occurredAt。収入はincomeAccountId,description,category。開始仕訳はequityAccountId,evidenceIds|
|GET /advances、POST /transactions/:id/settle・reverse|未精算一覧。精算は立替仕訳ID・occurredAt。収入逆仕訳は元仕訳ID・occurredAt・reason|
|GET /dashboard・accounts・transactions・audit-logs|口座別帳簿・予約・未精算・利用可能額、勘定、確定仕訳ヘッダー、監査。監査はオーナー限定|
|POST /evidence、GET /evidence・evidence/:id|最大5 MiBのバイナリ。元ファイル名は格納しない。閲覧は現時点で当該拠点の登録者だけ|
|POST /evidence/:id/parse|parser,confidence,fields。解析結果に版を付与。仕訳・照合状態を変更しない|
|POST /imports、GET /statements|source,externalAccountId,evidenceIdとrowsまたはcsv。CSV列順はexternalId,occurredAt,amount,currency,merchant。1要求30明細まで。取得元・口座・外部IDの重複を409で拒否|
|POST /matches|statementId,entryId,fundAccountId,matchedAmount,basis。人が割当を確定し、明細と仕訳両側の超過や同一原本の自己照合を拒否|
|POST /reconciliations|accountId,asOf,actualBalance,evidenceId,reason。履歴時点の帳簿と実残高・差額を保存|
|GET /reports/monthly・exports/transactions.csv|month=YYYY-MM 日本時間。勘定/借貸別合計または仕訳行。CSVはlimit/offsetでページング|
|POST /webhooks/line|x-line-signature。webhookEventIdで重複排除し、仕訳を生成しない|
一覧のlimitは1〜100、offsetは0以上。日時入力はタイムゾーン付き、永続化はUTC。業務上意味のある金額はJPY安全整数。承認・確定の競合は再読込の上で別の意図として操作する。通信失敗後の同じ操作は同じキー・同じ本文で再送する。

## v0.2 LINEグループポータル
追加API、失敗応答、連携・解除・深いリンクの契約は hybrid/security-api.md を参照。BOTのWebhookは現行の8コマンドを処理する。旧版の単純な受信記録の説明はこの追補で更新する。

## v0.3 表示用Queryの追加項目
会員・拠点・セッション条件、変更系APIはv0.2を継承する。GET /api/me の memberships に拠点 name、管理者専用 GET /api/members に短縮会員番号 label を追加。個人のLINE表示名やsubjectを新たに収集・表示しない。
GET /api/purchases と詳細の canVote は本人の有権者スナップショットと既投票を照合する。GET /api/advances の canSettle は購入時に保存した精算者に基づく。GET /api/transactions は当該拠点の借方合計 amount、利用可能な摘要 description、収入訂正の表示条件 canReverse を返し、取引日降順で並べる。canReverse は資金条件を確約しない。実行時にCommandが所属・権限・資金・履歴を再検査する。
GET /api/reports/monthly の name は科目名。summary/monthly は集計対象月 month も返す。区分・科目ID・取引日は従来どおりの型。データベース移行は不要。新UIとAPIは同じリビジョンを組にして提供する。
