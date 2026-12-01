# レビュー・移行・復旧

## 起点と再現手順

Git Bundleはv0.6 mainの1a27d48850b34f6f3c740f64068ec4d9ccc32907が前提。ZIPは展開してそのまま読めるソース一式。既存リポジトリで以下を実行するとローカルのレビュー用ブランチを作れる。

~~~sh
git bundle verify /path/to/joint-base-accounting-v0.7.bundle
git fetch /path/to/joint-base-accounting-v0.7.bundle refs/heads/feature/v0.7-user-accounting:refs/heads/review-v07
git switch review-v07
npm ci
npx playwright-core install chromium
npm run lint
npm run typecheck
npm test
~~~

Node 24.22以降。既存Chromiumを使う場合はCHROMIUM_PATHを指定。CAPTURE_V07=1で7画面を再撮影。npm testはWebビルドを含む。

## 移行

1. 対象DBとWorkerのバージョンを識別し、書き込み・ジョブ・Queuesを止める。滞留イベント数とDLQ、最終仕訳・監査の時点を記録する。
2. v0.6で0005まで適用済みであることを確認する。DBのバックアップとTime Travelの復元位置を保存し、R2は別に保護する。履歴・監査・元ファイルと参照キーはセットで復旧できるようにする。
3. 複製上で0006を適用する。既存の0001〜0005を再適用しない。新規DBを使うローカルリハーサル例を以下に示す。

~~~sh
npx wrangler d1 migrations apply joint-base-local --local --persist-to .tmp/review-d1
npx wrangler d1 execute joint-base-local --local --persist-to .tmp/review-d1 --command 'PRAGMA foreign_key_check'
~~~

4. 既存会計の件数、会計別・勘定別残高、仕訳明細、会員状態、購入ルール、証憑キー・監査・公開設定を照合する。下記の先頭2クエリは0行を期待する。既存会計は通常・運用中、元VIEWERは概要閲覧のみ。未連携会計を自動でグループに関連付けない。
5. 移行後のアプリ、API、Jobsのリリースを同じ版にそろえる。LINE Login／MINI AppとMessaging APIチャネルを同一Providerに配置し、API・JobsのLINE_CHANNEL_ID、LINE_SAME_PROVIDER_LOGIN_CHANNELがそのログインチャネルを指すことを管理画面で確認。LINE_ACCESS_TOKENはMessaging API側のSecret。WebhookはLINE_CHANNEL_SECRET・LINE_BOT_DESTINATION、入口URLはLINE_LIFF_URLを確認。旧枠設定や作成許可は不要。
6. 実環境はレビュー後に、試験グループで作成・参加・退出、WebとJobsの認可、会計間振替と通知を確認してから受付再開する。本改修での移行・復元試験はローカルのみ。

~~~sql
PRAGMA foreign_key_check;
SELECT w,e FROM lines GROUP BY w,e
 HAVING SUM(CASE WHEN side='DEBIT' THEN amount ELSE -amount END)<>0;
SELECT w,account,balance FROM balances ORDER BY w,account;
SELECT w,id,role,status FROM members ORDER BY w,id;
SELECT id,src,dst,status FROM interaccount ORDER BY created;
~~~

## 復旧

書き込みを再開する前の失敗は、API・Jobs・消費者を停止したまま保存したv0.6時点を別DBへ復元し、上記の照合とFK検査、R2参照検査を行う。照合後にv0.6ソース・Web・DB・キューの時点をそろえて復帰する。0006のテーブルだけを消すと、両帳簿の対応と承認証跡を失う。

再開後に正当な記帳がある場合は、先に現時点のDBとオブジェクトを退避し、差分の仕訳・証憑・監査・配信済みイベントを突合する。以前のバックアップで上書きすると、その間の取引が消える。正式記帳の訂正には対応する取引を残し、二重配信防止状態を確認してからキューを再開する。[D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

## 実LINEの受け入れ手順

1. テストグループA・B、別々の参加者、同一Providerの試験用チャネルを用意。グループ参加を許可したBOTをAに招待する。
2. iOS・Androidで案内の「会計を開く」を押す。ログイン・同意後に会計を作り、別ユーザーが申請。許可前後の概要・詳細・証憑を比較する。PCブラウザでもログインから同様に確認する。
3. Aの入口をBだけに所属するユーザーに転送し、情報を取得できないことを確認する。個人退出・BOT退出、プロフィール同意不足、トークン無効、外部API停止時も確認する。
4. オーナー2人で内部振替し、受取画面の由来と損益、同一リクエスト再送を確認。グループの会計名非公開・通知無効時の投稿も確認する。実機・実チャネル、クラウド上のキュー・D1復元は今回未検証。
