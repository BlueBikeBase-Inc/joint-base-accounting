# v0.7「会計を開く」の403

対象は v0.7 main の 2cee76b。現象はWebの入口から GET /api/me に到達した後の認可拒否。招待Webhook成功・入口行の存在だけでは、実際に受信した入口、ログインセッションの利用者、Messaging APIが返した本人を照合できたことまでは確認できない。

## 判明した問題

旧verifyGroupは入口・設定・DB照合を同じエラーで扱い、旧assertLineMemberはHTTP失敗、本文解釈の失敗、通信例外をすべてnullにしていた。事後に403だけから本番原因は断定できない。

別途、LIFFが新しい入口を復元できなかった際、同じタブに残った過去の入口を使って /api/me を呼び得る問題を確認した。今回の修正は一次リダイレクトを検知して旧入口・選択会計を破棄し、SDK初期化後に復元されたentryのみを新しい入口として採用する。liff.stateの内容を独自に解析しない。正常なアプリ内移動では現在の入口を保持する。

## 本番での切り分け

レビュー後、WebとAPIに同じ修正版を反映し、一度「会計を開く」を操作する。Workerの既存のログ閲覧手段で event=group_access を確認する。該当する /api/me のエラーレスポンスにある、サーバーが毎回発行するrequestIdで絞り込む。クライアントのコンソールにも event=group_launch、reason=group_home_failed と同じrequestIdが出る。所属確認前の起動失敗はWorkerにリクエストが届かないので、ブラウザ側を確認する。

| 場所・reason | 判定と確認箇所 |
|---|---|
| ブラウザ redirect_pending | LIFF一次URL。通常はSDKによる二次遷移が続く。ここで止まる場合はSDK初期化・エンドポイント設定を確認。 |
| ブラウザ liff_entry_not_restored / liff_entry_invalid | 一次遷移を検知した後に入口が復元されない、または入口が空・重複。実機でBOTリンク、LIFFエンドポイント、二次遷移を照合。 |
| ブラウザ entry_missing / Worker entry_missing | 前者は利用可能な入口がなくAPI送信前に停止。後者はWorker到達時に入口ヘッダーが空。 |
| channel_config_missing / channel_mismatch / messaging_token_missing | 当該Workerの比較用設定の欠落・不一致、またはMessaging用トークン設定の欠落。実際のチャネルのProvider所属はコンソールで照合する。 |
| db_entry_unknown / db_group_departed / db_user_channel_unmatched | 受信した入口に対応する行がない、退出世代が現在の入口以上、またはログイン済み利用者を設定チャネルの主体に照合できない。 |
| line_http_error | httpStatusはLINEが返した値。400はIDの形式等、404は該当グループ・BOT在籍・対象者の所属等が候補。401・403ではMessaging用アクセストークンとチャネルを確認。429は制限、5xxは上流障害を調査。単一のHTTP値から個人の退会と断定しない。 |
| line_network_error | 応答取得・本文受信中の通信例外。応答ヘッダー取得済みならhttpStatusも残る。 |
| line_profile_invalid / line_user_mismatch | JSONまたはuserIdが欠落・不正、または返ったuserIdが検証済みログイン主体と異なる。値自体は記録しない。 |
| group_home_verified | 当該 /api/me は検証とグループホーム取得まで成功。その後の操作が失敗する場合は該当リクエストを区別して確認。 |

共有する診断項目は event、reason、httpStatus、requestId のみ。Cookie、トークン、入口値、LINE・グループ・内部ユーザーID、URL全文、プロフィール、上流のエラー本文は収集しない。DB・Secret変更は不要。実チャネルでの再現、Workerの実際の上流応答、実機でのリダイレクト、修正後の復旧は今回のローカル検証の範囲外。

## 公式仕様

- [LIFFの起動・リダイレクト](https://developers.line.biz/en/docs/liff/opening-liff-app/) と [追加パラメータを読むタイミング](https://developers.line.biz/en/tips/2026/07/16/liff-url-additional-info/)
- [グループメンバーのプロフィール取得](https://developers.line.biz/en/reference/messaging-api/#get-group-member-profile)、[ProviderとユーザーID](https://developers.line.biz/en/faq/)、[プロフィール取得の同意](https://developers.line.biz/ja/docs/messaging-api/user-consent/)

## b2f9798で実機再現した送信前例外

stagingのログ3件は、いずれも line_network_error で httpStatus がなかった。この組み合わせはレスポンス取得前のcatchに一致する。リポジトリのstaging設定の互換日付は2025-11-01で、fetch_redirect_errorフラグは設定されていない。

同じ互換日付のworkerdで、同一のプロフィールURLと試験用Bearerヘッダーを使い、外部送信境界で到達数を計測した。redirect:errorでは「Invalid redirect value」で始まるTypeErrorが発生し、到達数は0だった。manualでは1回到達した。さらにb2f9798の実装をビルドして同じ境界で /api/me を呼び、元の403とステータスなしの警告を再現した。修正後は同じ試験で200になった。実グループのID・トークンは使っていない。

BOTのreplyは固定URLへのPOST、Bearer認証とJSON本文で、redirectを指定していない。プロフィール取得は動的なグループID・ユーザーIDを各パス要素としてエンコードした固定ホストへのGETで、同じBearer形式を使う。上記の比較ではURL・メソッド・ヘッダーを変えずに失敗を分離できた。[Cloudflareの公式仕様](https://developers.cloudflare.com/changelog/post/2026-11-28-fetch-redirect-error/)ではerrorモードは2026-12-22以降の互換日付で既定有効、それ以前は明示フラグが必要。

プロフィールとグループ名の取得にはmanualを指定し、既存のHTTP成功判定を維持した。302のプロフィール応答は403になり、元URLへの1回だけが記録される。リダイレクト先へのアクセスはない。グループ名の取得失敗時には従来どおり汎用名を表示する。以前のD1結合試験はWorkerのfetch関数自体を置換しており、ランタイムのRequest検証を通っていなかった。現在はworkerdのfetchを使用し、送信先の応答だけを試験用に置換している。

今後の例外には phase（fetch または response_body）、exceptionType、causeCode が付く。causeCodeは既知のリダイレクト設定エラーと許可リストにあるネットワーク原因コードを記録し、それ以外はunclassifiedとする。例外メッセージ・stack・causeオブジェクト・URL・ヘッダーは出力しない。LINEのHTTP応答を受け取った場合は従来どおりhttpStatusで判断できる。

修正版が実環境でgroup_home_verifiedになることは未確認。反映後にHTTPステータス付きの拒否へ変わった場合は、送信前障害を通過して得られた別の判定として調査する。DB・Secret・互換日付・フラグの変更は不要。
