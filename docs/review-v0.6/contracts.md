# v0.6 APIと永続化

以下の経路は /api が接頭辞。Webは既存の同一Origin、サーバー検証済みLINEセッションを使用する。操作本文のuser・group IDは認証情報に採用しない。

| 経路 | 入出力・権限 |
|---|---|
| GET onboard/entry/{entry} | 有効なグループの導入案内、選択可能なbinding、本人の参加・申請状態。非公開名は所属する承認済み会員だけに返す。離脱後の旧入口は403 |
| POST onboard/challenge | entry, kind=CREATE または JOIN。JOINはbinding必須。許可後の確定にはrequestも指定。idと一回だけ表示するcodeを返す |
| POST onboard/request | proof, name, purpose, mode=TRIAL/LIVE, publish。本人確認済みCREATEを消費し、対象グループ名を公式APIで確認。許可待ちidを返す |
| GET onboard/requests、POST onboard/approve | 運営者のみ。用途・グループ・申請者を照合してidを個別許可。付与は申請1件のみ |
| GET/POST onboard/limits | 運営者のみ。workspaces, groups, per_group, members, representatives, versionを送る。古い版を409で拒否し変更を記録 |
| POST onboard/create | idと当該申請専用の新しいproof。許可と利用枠をDB内で検証しworkspaceを返す。開始仕訳・初期残高の自動記帳は行わない |
| POST onboard/join | JOINのproofを消費。対象bindingと有効な親を再確認してPENDING会員を作成。既存会員の再作成・上書きは409 |
| POST members/{member}/{approve,reject} | 既存のオーナー操作と楽観ロック。承認時にOPERATOR/VIEWERを指定 |
| GET viewer/{balance,monthly,recent} | X-Workspace-Idと有効なVIEWER会員を照合。既存Query Serviceの安全な要約を返す |
| POST line-groups/{binding}/group-policy | 既存のversion・scopes・topicsに任意のpublishNameを追加。省略時は公開名設定を保持 |
| POST webhooks/line | 生バイトの署名、宛先、イベントIDと発言元を検証。join、leave、message、選択postbackを処理。会計コマンドへの書き込み経路は追加しない |

**状態遷移**　確認文は発行 → 検証済み → 消費。期限・停止・退出・解除を都度確認する。期限は発行から600秒。申請は許可待ち → 許可済み → 発行済み。発行・消費が失敗した場合はトランザクション全体を戻す。拒否、競合、利用枠超過には既存の403・409・429契約を利用する。

| 0005で追加する領域 | 内容 |
|---|---|
| group_entries / group_greetings | 署名検証済みグループの入口と在籍期間ごとの初回案内。既存の有効な親をバックフィル |
| group_challenges / confirm_targets | ハッシュ、内部ユーザー、対象グループ・binding・操作、発行・期限・検証・使用時刻、確定対象申請 |
| creation_requests / creation_group_labels | 申請者・グループ・用途・名称・区分、許可者と発行結果、申請時に取得したグループ名 |
| onboarding_names / active_group_accounts_view | 会計名の公開許可と、停止・離脱・終了を除外した親子関係 |
| member_profiles | usersに紐付けた検証済みログイン由来の表示名。既存会員の再登録不要 |
| onboarding_limits / rollout_settings / rollout_changes | グループ導入枠・一般代表者の個別許可モード・変更履歴 |

既存line_group_bindingsの主キー・外部キーは維持し、有効行の一意性をgからwへ変更する。既存のv0.5連携コードは保守用の単独連携経路として競合防止を維持する。複数会計の追加には運営者の個別許可が必要。連携中の会計では旧招待APIによるグループ証明の迂回を拒否する。
