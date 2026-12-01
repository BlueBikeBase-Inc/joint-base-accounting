import type {
  QueryResult,
  SummaryKind,
  Screen,
} from "../../../packages/contracts/src/index.ts";
import { registry } from "./registry.ts";
const yen = (n: unknown) =>
  typeof n === "number" ? n.toLocaleString("ja-JP") + "円" : "未取得";
const formats: Record<
  SummaryKind,
  (r: QueryResult[number], i: number) => string
> = {
  balance: (r, i) =>
    (/現金/.test(String(r.name))
      ? "現金"
      : /預金|銀行/.test(String(r.name))
        ? "預金"
        : "資金勘定 " + (i + 1)) +
    "　帳簿 " +
    yen(r.book) +
    "／予約 " +
    yen(r.reserved) +
    "／未精算 " +
    yen(r.unsettled) +
    "／使用可能 " +
    yen(r.available),
  monthly: (r) =>
    String(r.month) +
    "　収益 " +
    yen(r.income) +
    "　費用 " +
    yen(r.expense) +
    "　差引 " +
    yen(r.net),
  recent: (r) =>
    String(r.day) +
    "　" +
    ({
      INCOME: "収益受領",
      TRANSFER: "資金移動",
      PURCHASE: "購入",
      SETTLEMENT: "立替精算",
      REVERSAL: "訂正",
      OPENING: "開始残高",
    }[String(r.source)] ?? "仕訳") +
    "　仕訳額 " +
    yen(r.amount),
  pending: (r) =>
    "購入 " +
    r.count +
    "件　賛同 " +
    r.yes +
    "票／必要 " +
    r.required +
    "票　資金移動 " +
    r.transfers +
    "件",
};
function buttonRows<T>(buttons: T[]) {
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2)
    rows.push({
      type: "box",
      layout: "horizontal",
      spacing: "sm",
      margin: "sm",
      contents: buttons.slice(i, i + 2),
    });
  return rows;
}
export function present(
  label: string,
  link: string,
  kind: SummaryKind | undefined,
  rows: QueryResult | null,
  help: boolean,
  linkFor: (s: Screen) => string,
  binding?: string,
) {
  const lines = kind && rows ? rows.slice(0, 8).map(formats[kind]) : [];
  if (kind === "balance" && rows?.length)
    lines.unshift(
      "現在使えるお金は" +
        BigInt(rows[0].totalAvailable).toLocaleString("ja-JP") +
        "円です。",
    );
  const controls = help
    ? [
        { type: "text", text: "確認する", weight: "bold" },
        ...buttonRows(
          [...registry]
            .filter(([, v]) => v.query)
            .map(([text, v]) => ({
              type: "button",
              height: "sm",
              style: "secondary",
              action: binding
                ? {
                    type: "postback",
                    label: v.label,
                    data: "select:" + binding + ":" + text,
                  }
                : { type: "message", label: v.label, text },
            })),
        ),
        { type: "text", text: "操作する", weight: "bold" },
        ...buttonRows(
          (
            [
              ["収入登録", "incomes"],
              ["購入申請", "purchases"],
              ["承認", "purchases"],
              ["立替精算", "advances"],
              ["資金移動", "transfers"],
              ["会計アプリ", "dashboard"],
            ] as const
          ).map(([label, screen]) => ({
            type: "button",
            height: "sm",
            style: "secondary",
            action: { type: "uri", label, uri: linkFor(screen) },
          })),
        ),
      ]
    : [];
  if (kind && !rows)
    lines.push(
      "このグループでは" +
        label +
        "の公開が設定されていません。会計画面で確認できます。",
    );
  if (rows && !rows.length) lines.push("該当するデータはありません。");
  if (rows && rows.length > 8) lines.push("続きは画面で確認");
  return {
    type: "flex",
    quickReply: {
      items: [
        {
          type: "action",
          action: {
            type: "message",
            label: "会計メニュー",
            text: "会計メニュー",
          },
        },
      ],
    },
    altText: label,
    contents: {
      type: "bubble",
      body: {
        type: "box",
        layout: "vertical",
        contents: [
          { type: "text", text: label, weight: "bold" },
          ...controls,
          ...lines.map((text) => ({
            type: "text",
            text,
            wrap: true,
            size: "sm",
          })),
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "button",
            action: { type: "uri", label: "画面を開く", uri: link },
          },
        ],
      },
    },
  };
}
