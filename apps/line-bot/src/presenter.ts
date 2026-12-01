import type {
  QueryResult,
  SummaryKind,
  Screen,
} from "../../../packages/contracts/src/index.ts";
import { registry } from "./registry.ts";
const yen = (n: unknown) => Number(n).toLocaleString("ja-JP") + "円";
const formats: Record<
  SummaryKind,
  (r: QueryResult[number], i: number) => string
> = {
  balance: (r, i) =>
    "資金勘定 " +
    (i + 1) +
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
    yen(Number(r.income) - Number(r.expense)),
  recent: (r) =>
    String(r.day) +
    "　" +
    ({
      INCOME: "収益受領",
      PURCHASE: "購入",
      SETTLEMENT: "立替精算",
      REVERSAL: "訂正",
      OPENING: "開始残高",
    }[String(r.source)] ?? "仕訳") +
    "　仕訳額 " +
    yen(r.amount),
  pending: (r) =>
    "承認待ち " +
    r.count +
    "件　賛同 " +
    r.yes +
    "票／必要 " +
    r.required +
    "票",
};
export function present(
  label: string,
  link: string,
  kind: SummaryKind | undefined,
  rows: QueryResult | null,
  help: boolean,
  linkFor: (s: Screen) => string,
) {
  const lines = kind && rows ? rows.slice(0, 8).map(formats[kind]) : [];
  const controls = help
    ? [
        ...[...registry]
          .filter(([, v]) => v.query)
          .map(([text, v]) => ({
            type: "button",
            action: { type: "message", label: v.label, text },
          })),
        ...(
          [
            ["収入登録", "incomes"],
            ["購入申請", "purchases"],
            ["承認", "purchases"],
            ["立替精算", "advances"],
            ["会計アプリ", "dashboard"],
          ] as const
        ).map(([label, screen]) => ({
          type: "button",
          action: { type: "uri", label, uri: linkFor(screen) },
        })),
      ]
    : [];
  if (rows && !rows.length) lines.push("該当なし");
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
