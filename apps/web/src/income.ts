interface Account {
  id: string;
  name: string;
  kind: string;
}
export function incomeFields(accounts: Account[]) {
  const choices = (kind: string) =>
    accounts.filter((a) => a.kind === kind).map((a) => [a.id, a.name]);
  const funds = choices("FUND"),
    income = choices("INCOME");
  if (!funds.length || !income.length) return null;
  return [
    [
      "category",
      "何のお金か",
      "",
      [
        ["", "選択してください"],
        ...["売上", "会費", "その他"].map((x) => [x, x]),
      ],
    ],
    ["amount", "金額（円）", "number"],
    ["paymentAccountId", "入金先", "", [["", "選択してください"], ...funds]],
    ["incomeAccountId", "収益科目", "", [["", "選択してください"], ...income]],
    ["description", "内容"],
    ["occurredAt", "受領日時（日本時間）", "datetime-local"],
  ];
}
