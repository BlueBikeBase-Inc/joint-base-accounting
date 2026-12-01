# 導入・検証手順
Node 24.22以降。npm ci、npm run web:build、npx wrangler d1 migrations apply joint-base-local --local、npm run dev。ジョブは npx wrangler dev -c wrangler.jobs.jsonc（本番では両Workerに同じ環境のD1/R2をバインド）。npm test はビルド後、SQLite・Miniflare・Chromium試験を実行。ブラウザは npx playwright-core install chromium、または CHROMIUM_PATH で指定する。
v0.5の拠点発行・LINE連携・移行は [運営者向け手順](review-v0.5/operations.md) を参照。

## 従来環境の初期設定
1. 環境別にLINEチャネル・LIFF URL、D1、非公開R2、Queue・DLQを用意する。ローカル用IDを実環境へ流用しない。LINE_CHANNEL_ID、LINE_CHANNEL_SECRET、LINE_ACCESS_TOKENは対応するWorkerで設定。apps/web/public/config.json の liffId は公開値。PCでのリダイレクト先とopenid scopeを実機で確認。
2. 検証済みLINEユーザーが一度ログインした後、管理者が本人とsubjectの対応を別経路で確認する。scripts/bootstrap.mjs は workspaceId,name,ownerMemberId,lineChannelId,verifiedSubject,accounts（id,name,kind の配列）のJSONから初期化SQLを生成する。レビュー後に単一D1バッチとして適用する。自己申告による最初のオーナー取得は受け付けない。
3. 初期policyはNULL。承認対象・必要票・権限・口座・証憑要否を決定した拠点だけに設定。契約は packages/procurement/src/index.ts の Policy と検証関数。openingMembers は開始仕訳登録者の内部会員ID。期限・棄権・離脱・反対による打切り等を必要とする運用は対応する判定ロジックができるまで有効化しない。既存申請のルールは固定。
4. 通知は本人照合と同意のある宛先を notification_links に登録する。外部APIへの支払い・送金は扱わない。PDFは FILE_SCANNER 内部Service binding が必要。POST /scan にバイナリを渡し、成功JSONの clean:true のみを受理する。JPEG/PNGはシグネチャ判定、ダウンロード専用。運用では全原本のスキャン、WAF、RATE_LIMITER binding、権限とSecretsのローテーションを設定する。
## リリース判定
PRで型・境界・単体・契約・並行・障害・ローカルWorker・ブラウザ試験。対象アカウントと環境が決まったらstaging専用設定でマイグレーション、API・Jobs・Assetsを配備する。Remote D1で10万円の残高に対する7万/5万の同時予約、同一キー再送、取消対確定、最終書込失敗を実行。終了時に仕訳・予約・監査・outbox・再送結果を突合する。
LINEアプリ・PCで本人確認、会員停止と旧Cookie、再ログイン、同意済み通知・重複配信、他拠点の証憑アクセスを実機で検証。Queue障害を注入し、再試行とDLQで会計残高を維持することを確認する。
D1エクスポートとR2原本を別の権限境界へ保管する。隔離した復元先へ取り込み、拠点・勘定別残高、仕訳件数、未精算債務、予約合計、外部キー、原本件数とSHA-256を照合する。RPO/RTO・保管期間を決定し、処理時間と欠損範囲を記録する。実環境復旧は未実施。
失敗時は新規書込みを止め、影響範囲と最終正常時点を特定する。破壊的な逆マイグレーションは避け、隔離復元・突合後に運用担当者の承認を得て切り替える。実機結果とレビュー後にproductionを別設定で配備する。
収入訂正の実行者は policy.reversalMembers に明示する。予約と未精算債務に必要な額を割り込む逆仕訳は成立しない。承認済み購入も取消後に予約が解放される。

## v0.3 運用差分
今回の確認はローカル限定。レビュー時は対応するWeb/API/BOTを同一コミットに揃える。マイグレーション、初期登録SQL、設定の再投入は不要。ロールバックは3つのコードをv0.2に戻す。追加DTOは読取のみ。実チャネルでのLIFF再認証、Flexの表示・タップ、アナウンスからの再利用、未公開時の誘導は、環境と実機の確認ができる段階で試験する。
