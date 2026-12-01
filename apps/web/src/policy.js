export function policyForm(root, value, members, accounts, form, api) {
  const memberChoices = members.map((m) => [m.id, m.label]),
    options = (kind) =>
      accounts.filter((a) => a.kind === kind).map((a) => [a.id, a.name]);
  const flags = [
    ["", "選択してください"],
    ["yes", "はい"],
    ["no", "いいえ"],
  ];
  const fields = [
    ["eligible", "承認対象者", "multiple", memberChoices],
    ["required", "必要な賛同票数", "number"],
    ["self", "申請者自身の投票を許可", "", flags],
    ["cancel", "取消できる会員", "multiple", memberChoices],
    ["complete", "購入確定できる会員", "multiple", memberChoices],
    ["fund", "資金勘定", "", options("FUND")],
    ["expense", "費用勘定", "", options("EXPENSE")],
    [
      "reserveMode",
      "支払い方式",
      "",
      [
        ["", "選択してください"],
        ["DIRECT_ONLY", "拠点から直接支払い"],
        ["HOLD_ADVANCES", "個人立替も許可"],
      ],
    ],
    [
      "liability",
      "立替時の負債勘定",
      "",
      [["", "未設定"], ...options("PAYABLE")],
    ],
    ["limit", "立替上限（円）", "number"],
    ["settlers", "精算できる会員", "multiple", memberChoices],
    ["evidenceRequired", "証憑を必須にする", "", flags],
    ["openingMembers", "開始仕訳の登録者", "multiple", memberChoices],
    ["reversalMembers", "訂正できる会員", "multiple", memberChoices],
  ];
  root.append(
    document.createTextNode(
      value
        ? "設定変更は以降の申請に適用されます。"
        : "未設定です。運営で合意した内容を入力してください。",
    ),
  );
  const f = form(root, "承認・支払いルール", fields, async (b, k) => {
    const { liability, limit, settlers, ...policy } = b;
    policy.noVote = "RECORD_ONLY";
    policy.self = b.self === "yes";
    policy.evidenceRequired = b.evidenceRequired === "yes";
    policy.version = (value?.version ?? 0) + 1;
    if (b.reserveMode === "HOLD_ADVANCES" || liability) {
      if (!liability || !Number.isSafeInteger(limit) || limit < 1)
        throw Error("負債勘定と立替上限を確認してください。");
      policy.advance = { liability, limit, settlers };
    }
    await api("policy", { policy, expectedVersion: value?.version ?? 0 }, k);
  });
  const original = { ...value, ...value?.advance };
  for (const [key] of fields) {
    const el = f.elements.namedItem(key);
    el.required = !el.multiple && !["liability", "limit"].includes(key);
    const v = original[key];
    if (v == null) {
      if (!el.multiple && el.tagName === "SELECT") el.selectedIndex = -1;
      continue;
    }
    if (el.tagName === "SELECT") {
      const selected = Array.isArray(v)
        ? v
        : [typeof v === "boolean" ? (v ? "yes" : "no") : String(v)];
      for (const id of selected)
        if (![...el.options].some((o) => o.value === id))
          el.add(new Option("既存の設定（現在は選択対象外）", id));
      for (const o of el.options) o.selected = selected.includes(o.value);
    } else el.value = v;
  }
}
