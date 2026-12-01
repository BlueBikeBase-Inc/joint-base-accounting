# 利用者APIの差分契約

ベースは同一オリジンの /api。POSTはOrigin照合を行う。ログインはLINE IDトークンをPOST /auth/lineへ渡し、検証後にSecure・HttpOnlyのセッションCookieを受け取る。LINE署名付きPOST /webhooks/lineは独立した入口。リクエスト原文を署名検証する。

グループ内の呼び出しに X-Group-Entry（案内URLの不透明なentry）、会計内ではさらに X-Workspace-Id を付ける。IDを知るだけでは認可されない。作成・会計コマンドには Idempotency-Key を付け、再送時は元のキー・本文を維持する。

| メソッド・経路 | 本文・結果 |
|---|---|
| GET /me | グループ、会計の選択肢、自身の参加状態、許可操作。公開設定に従って名称を伏せる。 |
| POST /group/accounts | name、kind（REGULAR／PERIOD）、publish。PERIODはstart・end（YYYY-MM-DD）必須。workspaceを返す。 |
| POST /group/join | binding。既に申請中なら再登録しない。 |
| GET・POST /group/recover | 選択可能な既存会計を返す。POSTはworkspaceで対象を指定し、未連携・本人が有効なOWNERであることを確定時に再確認する。 |
| POST /members/{id}/approve・role | expectedVersion、role=MEMBER、operations（許可操作の配列）。権限名の一覧はGET /meのoperations。同じ会計のOWNERのみ。 |
| GET /lifecycle | phase、version、期間、クローズを妨げる未処理件数・残高勘定数。 |
| POST /lifecycle | state=SETTLING または CLOSED、取得したversion。成立時はstateを返す。 |
| GET /settlements | rowsは自会計が当事者の取引。targetsは選択可能な相手。兼任OWNERにのみ相手側の入金先候補を返す。 |
| POST /settlements | binding、fund、principal、surplus、note、classification=INTERNAL、entity、sameEntity=true。兼任ならdestinationFundも指定。正の合計額・整数円。結果は取引id。 |
| POST /settlements/{id}/accept | 受取側OWNER。fund、entity、sameEntity=trueを照合。二帳簿を一括転記。 |
| POST /settlements/{id}/cancel | 当事会計のOWNERが未確定依頼を取り消す。 |
| POST /settlements/{id}/reverse | 元受取側から反対取引を申請。entity、sameEntity=true、note。元の金額・勘定・当事者と対応付ける。 |
| GET /reports/totals・monthly・movements | month=YYYY-MM。順に損益集計、勘定・借貸別の月計、内部振替の相手会計・方向・摘要・金額内訳。 |
| GET /income/accounts | 収入登録の選択に用いる有効な資金・収益勘定のみ。 |
| POST /line-groups/{id}/group-policy | 通知対象イベントと名称公開。旧公開スコープはデータ互換のため保持する。BOTの「会計」返信は金額・履歴を含まない。 |

旧 /platform/*、/onboard/*、/members/join、/access-codes は公開対象外。他の既存会計APIにも操作別ゲートを適用する。未認証401、所属・権限拒否403、対象外経路404、入力不備400、状態・残高・冪等矛盾409、頻度上限429。HTTPステータスと共通エラーを利用し、内部例外を利用者に返さない。
