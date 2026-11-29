import type {
  QueryResult,
  SummaryKind,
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
    "／使用可能 " +
    yen(r.available),
  monthly: (r) => "収入 " + yen(r.income) + "　費用 " + yen(r.expense),
  recent: (r) => String(r.day) + "　" + yen(r.amount),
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
) {
  const lines = help
    ? [...registry].map(([k, v]) => k + "　" + v.label)
    : kind && rows
      ? rows.slice(0, 8).map(formats[kind])
      : [];
  if (rows && !rows.length) lines.push("該当なし");
  if (rows && rows.length > 8) lines.push("続きは画面で確認");
  return {
    type: "flex",
    altText: label,
    contents: {
      type: "bubble",
      body: {
        type: "box",
        layout: "vertical",
        contents: [
          { type: "text", text: label, weight: "bold" },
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
