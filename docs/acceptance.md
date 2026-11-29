# 受入条件と検証範囲
仕様書17章の対応表。ローカル実行結果は test-results.txt に保存。A は tests/accounting.test.mjs、C は tests/contracts.test.mjs、D は tests/d1.test.mjs、B は tests/browser.test.mjs。A の競合試験はファイルDBに独立した接続を開き、別スレッドでcommit直前を同期する。D はMiniflare内のWorkerがD1/R2バインディングを呼ぶ。B はビルドした画面と本物のAPI関数を使用し、テストセッションを設定する。
|ID|画面／操作|主なAPI・DB|自動検証と残る受入|
|---|---|---|---|
|T01|残高・履歴|dashboard/transactions、sessions/members|A 未承認・閲覧制限・他拠点で拒否|
|T02|購入確定|complete、purchases|A 承認前を拒否|
|T03|購入前取消|cancel、purchases/audit|A 承認後の取消とOTHER補足|
|T04|取消済み購入|complete、purchases|A 確定失敗。仕訳件数不変|
|T05|予約額|cancel、reservations|A RELEASED|
|T06|再送|complete、entries/idempotency|A/D 仕訳と資金変動が1回|
|T07|賛同・残高|vote、votes/reservations|A 10万円に7万・5万を同時予約し片方成立、票は2件保持。remote D1再試験要|
|T08|立替・精算|complete/settle、advances/lines|A 精算前後の費用、債務、使用可能額を照合|
|T09|収入・購入|incomes/complete、entries/lines/accounts|A 不均衡・不正整数・無効な参照・確定後更新を拒否|
|T10|通知|Jobs、outbox/deliveries|A Queue失敗→再送・LINE模擬障害後も残高維持。実際の友だち条件は未検証|
|T11|証憑閲覧|GET evidence/:id、evidence/R2|A 他拠点・他登録者を拒否|
|T12|購入確定|complete、全関連表|A 最終書込で障害注入、件数・状態不変。D 証憑不足で先行更新をrollback|
|T13|変更系再送|Idempotency-Key、idempotency|A 同一結果、内容相違409、旧会員の再送拒否。D 同一キー同時送信|
|T14|取消対確定|cancel/complete、version|A 同一版で別接続から競合、成功は1件。staging未実施|
|T15|会員停止|suspend、members/sessions|A 古いCookieで403。実LINE端末は未実施|
|T16|解析と照合|evidence/:id/parse、parsed_evidence/matches|C 誤金額・高信頼度でも照合されず、人の明示割当で状態更新。外部OCR未接続|
|T17|CSV取込|imports、statement_items|A/C 複合一意制約、引用符と分割割当|
|T18|孤立原本|evidence、STAGING/QUARANTINE、Jobs|A オブジェクト保存後のタイムアウトを注入し回収。R2実環境未実施|
|T19|復旧|バックアップ→別DB|A SQLiteの復元で勘定別残高とFKを照合。D1とR2の一体復旧・RPO/RTOは未検証|
## 段階別の検証証跡
0 型検査・整形検査・依存境界・エラー応答とイベント契約。1 LINE検証応答の差替え、会員停止、別人・別拠点・不正Originの拒否。2 正負・安全整数・集計・勘定FK、生成操作列。3 投票・取消・資金不足の永続化。4 二接続の競合、障害注入、ローカルD1バッチ。5 R2の保存・読取、CSV・重複・分割照合、原本の孤立回収。6 再送・重複通知、署名済webhookの重複排除。7 モバイル寸法のChromium操作。8 ローカル復元。実環境の検証対象は operations.md の判定手順を参照。

## v0.2 追加受入
hybrid/operations.md にBOT01〜BOT15を対応付けた。tests/hybrid.test.mjs、tests/architecture.test.mjs、ブラウザ試験を実行する。最新結果は docs/test-results-v0.2.txt。
