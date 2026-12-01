# API 契約（実装済み）
全て同一オリジン。変更系はOriginを照合、JSONを検証する。会員業務にはセッションCookie、X-Workspace-Id、変更時のIdempotency-Keyを送る。本人と実行者はサーバー決定。エラーは error.code/message/details/requestId を返す。通常の書込成功は id/version。ルール未設定は409 POLICY_UNCONFIGURED。証憑原本アップロードはバイナリ、閲覧はattachment。Webhookは生の本文のHMACを照合する。auth/line はトークン交換、Webhooksは提供元イベントIDが重複排除単位。
|メソッドとパス（接頭辞 /api）|入力・結果|
|---|---|
|POST /auth/line、GET /me|idToken → HttpOnly/Secure/SameSite Cookie。meは本人IDと所属|
|POST /members/join|対象拠点の有効な招待コードを invite に指定。初期状態はPENDING。再送時に最初の結果を返す|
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

## v0.4 資金移動・履歴
全パスは /api 配下。既存のセッション・X-Workspace-Id・会員状態・運営権限を検証する。POSTには同一OriginとIdempotency-Keyが必要。同一キー・同一内容は同一結果、異なる内容は409。日時はオフセット付きISO、金額はJPYの正の安全整数。

| メソッド・パス | 入出力 |
|---|---|
| GET /transfer-rules | オーナーのみ。移動元・版・設定JSON |
| POST /transfer-rules | オーナーのみ。src、expectedVersion（新規0）、policy。eligible、required、self、execute、cancel、evidenceRequired、noVote を明示 |
| GET /transfers、GET /transfers/{id} | 一覧はlimit/offset。状態、版、予約の根拠となる申請額、移動方向、票・時刻、実行者、関連仕訳を返す |
| POST /transfers | src、dst、amount、purpose、note（任意）、planned（YYYY-MM-DD）。返却はid、version |
| POST /transfers/{id}/vote | expectedVersion、decision（YESまたはNO） |
| POST /transfers/{id}/cancel | expectedVersion、reason。承認済みでも未記帳なら予約を解放 |
| POST /transfers/{id}/execute | expectedVersion、actualAmount、occurredAt、evidenceIds。失敗時は予約を維持 |
| POST /transactions/{id}/reverse | occurredAt、reason。既存の訂正契約をTRANSFERにも適用 |
| GET /history/calendar | month=YYYY-MM。JSTの日別件数。0件日は行を省略 |
| GET /history/day | day=YYYY-MM-DD、limit/offset、任意のentry。仕訳単位で降順 |
| GET /history/accounts | 履歴の絞り込み用。無効化された勘定も選択可 |

履歴の共通フィルタは kind、account、from、to。日付範囲の両端を含む。証憑リンクは本人所有かつFINALに限定し、取得時にも既存の証憑認可を通す。変更イベントは transfer.submitted / voted / approved / rejected / cancelled / executed、ルール更新は transfer.rule。voted と rule はグループ通知の選択肢から除外。403は権限、409は版競合・資金不足・設定未完了等、422は証憑不足等を既存のエラーコードで識別する。

## v0.5 権限・導入API

パスは /api 配下。Web更新は既存のセッション・同一Origin・Idempotency-Keyを使用する。指定した拠点への所属・会員状態・ロール・利用状態をサーバーで検証する。運営者APIではサーバー側に付与された管理資格を検証する。

| 操作 | 入出力・条件 |
|---|---|
| GET /me | 本人の所属に運用区分・利用状態を追加。退会・参加却下済み拠点を除外。platformAdmin は信頼済み資格から導出 |
| GET /platform/workspaces | 運営者専用。名称・区分・状態・作成日時・版等。会計データは含まない |
| POST /platform/workspaces | name、mode（TRIAL/LIVE）。発行者本人が初代OWNER。id、versionを返す |
| POST /platform/workspaces/{id}/status | enabled、expectedVersion。停止・再開の結果と操作を保管。旧拠点の初版は0 |
| POST /access-codes | OWNER限定。kind=LINK/INVITE。同じ種類の旧コードを取消し、新しいidと一度限りの平文codeを返す。同一キーの再送は同一idとcode=null。紛失時は新しいキーで再発行 |
| GET /access-codes | 本人・対象拠点の期限内の未完了LINK受付だけを返す。秘密値を含まない |
| POST /access-codes/{id}/inspect・confirm・cancel | 発行者である現役OWNER限定。inspectでLINEの在籍情報と表示名を照合。confirmは画面で確認したnameを送信（名称なしで在籍確認できた場合は空文字）。コード消費と初期非公開の連携を一括確定。消費済みの再操作は拒否 |
| POST /line-groups/{id}/name | 現在の拠点の有効な連携についてLINEから表示名を再取得する。既存の解除・公開設定APIは継続 |
| POST /members/join | 対象拠点ヘッダーとinviteが必要。単回使用。PENDINGで参加後、従来の承認操作を別途行う |

旧GET /line-group-candidates と旧POST /line-groups は404。署名済みWebhookは完全一致する「会計連携 」と32桁の小文字16進コードだけを受付し、会計変更を行わない。発行・受付・確定・取消はcode.*、連携解除はgroup.unbindとして監査する。停止中は通常の会計・証憑・CSV・BOTを遮断する。管理者は運営APIから状態を確認できる。

GET /history/calendar の各日行に sales、income、expense、net を追加。売上は収入登録時の監査区分が「売上」の元仕訳とその逆仕訳の収益寄与額。既存データで区分を特定できない収益は収益合計に含め、売上の内訳には推定加算しない。全行が確定仕訳単位で、日・種別・勘定の既存フィルタが適用される。

[v0.6 のグループ導入・利用枠・閲覧専用APIとDB契約](review-v0.6/contracts.md)
