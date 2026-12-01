import type {
  SummaryKind,
  Screen,
} from "../../../packages/contracts/src/index.ts";
interface Definition {
  label: string;
  screen: Screen;
  query?: SummaryKind;
}
export const registry = new Map<string, Definition>([
  ["/help", { label: "会計メニュー", screen: "dashboard" }],
  ["/残高", { label: "資金残高", screen: "dashboard", query: "balance" }],
  ["/収支", { label: "今月の収支", screen: "reports", query: "monthly" }],
  ["/履歴", { label: "最近の取引", screen: "transactions", query: "recent" }],
  ["/承認待ち", { label: "承認待ち", screen: "purchases", query: "pending" }],
  ["/購入申請", { label: "購入申請", screen: "purchases" }],
  ["/売上登録", { label: "売上登録", screen: "incomes" }],
  ["/資金移動", { label: "資金移動", screen: "transfers" }],
  ["/会計", { label: "会計ホーム", screen: "dashboard" }],
]);
export function parse(text: unknown) {
  if (typeof text !== "string") return;
  const command = text.trim();
  return registry.get(command === "会計メニュー" ? "/help" : command);
}
