# 共同拠点会計システム

現行のv0.7では、利用者がLINEグループから会計を作成・運用できます。[v0.7の実装・設計・実画面・テスト・移行手順](docs/review-v0.7/README.md) を参照してください。以下の各版の説明は当時の仕様です。
設計正本は docs/specifications/baseline-v0.1.pdf（全21ページ）。新規プロジェクト。計画・要件追跡は docs/plan.md、設計判断は docs/adr/decisions.md を参照。
Node 24.22 以降で npm test。テスト用 SQLite はメモリまたは一時ファイルを使用する。npm install 後 npm run typecheck。ローカル起動は npm run dev。テスト用方針を実運用に転用しない。

## 内容
- 仕様と段階計画は docs/plan.md。ADRは docs/adr/decisions.md。要件IDから機能・DB・試験への対応は docs/acceptance.md。
- 導入準備とstaging・復元の判定手順は docs/operations.md。実行結果は docs/test-results.txt。
- npm ci で固定依存を導入し、npx playwright-core install chromium または CHROMIUM_PATH を設定。npm run lint、npm run typecheck、npm test を実行する。
- 画面は apps/web、HTTP Workerは apps/api、非同期Workerは apps/jobs、ドメインと共通契約は packages、スキーマは migrations。業務ルールが未設定の拠点は通常の購入を開始できない。

## LINE BOT・MINI App ハイブリッド版 v0.2
現行設計は docs/specifications/integrated-v0.2.pdf。追加設計と図のソースは docs/hybrid/。初期化は migrations/0001.sql と 0002_line_portal.sql の順。すでに0001適用済みの環境では追加分だけを適用。グループの初期公開・通知は無効。設定、コマンド表、導入判定は docs/hybrid/operations.md と architecture.md。

## v0.3 レビュー
改修の優先順位は docs/v0.3-plan.md、検証結果・スクリーンショット・レビュー手順は docs/review-v0.3/README.md。既存DBへ変更を適用する手順はありません。

## v0.5 複数拠点への導入

新規拠点は信頼されたサービス運営者がWebで作成します。各拠点オーナーは所属拠点で招待コード・LINE連携コードを発行できます。現行の移行順は0001〜0004です。新規作成時は開始残高・購入／移動ルールとも未設定です。

[レビュー報告と画面](docs/review-v0.5/README.md) · [初期設定・費用・復旧](docs/review-v0.5/operations.md) · [API契約](docs/api.md)

v0.6 のグループ導入、構成図、設定・移行、検証結果は [v0.6レビュー資料](docs/review-v0.6/README.md) に収録しています。
