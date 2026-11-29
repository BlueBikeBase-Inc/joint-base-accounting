LINEおよびCloudflareの公式文書を2026年11月29日に確認した。運用に影響する点は以下のとおり。
- 発信者を会員に結びつける前提は同一プロバイダー。異なるプロバイダーの同一人物は異なるIDになる。[ユーザーIDの取得](https://developers.line.biz/en/docs/messaging-api/getting-user-ids/)
- グループ参加許可は初期無効。同一グループに参加できる公式アカウントは同時に1つ。[グループトークの仕様](https://developers.line.biz/en/docs/messaging-api/group-chats/)
- 原文・channel secretで署名を検証する。デコードや整形後の文字列を署名照合に使わない。[署名の検証](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/)
- Reply tokenは一回限りで、通常はWebhook受信から1分以内に使用する。Pushの再送キーとreplyの再送は別の仕組み。[Messaging APIリファレンス](https://developers.line.biz/en/reference/messaging-api/nojs/)
- MINI Appの共有URLとendpoint URLは異なる。LIFF初期化とリダイレクト後に画面・拠点を決める。[LIFFの起動](https://developers.line.biz/en/docs/liff/opening-liff-app/)・[MINI Appのパーマネントリンク](https://developers.line.biz/en/docs/line-mini-app/develop/permanent-links/)
- D1のbatchで業務行とOutboxを確定する。Queuesでは同じメッセージが複数回届き得るため、配信履歴と再送キーを持つ。[D1 Database](https://developers.cloudflare.com/d1/worker-api/d1-database/)・[Queuesの配送保証](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)
