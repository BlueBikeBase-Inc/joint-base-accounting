import { node, money, jst } from "./ui.js";
import { instantJST } from "./labels.ts";
const yn = [
  ["YES", "賛同"],
  ["NO", "反対"],
];
const reasons = [
  ["OUT_OF_STOCK", "在庫切れ"],
  ["PRICE_CHANGED", "価格変更"],
  ["NO_LONGER_NEEDED", "不要になった"],
  ["ALTERNATIVE_SELECTED", "代替品を選択"],
  ["INPUT_ERROR", "入力誤り"],
  ["OTHER", "その他"],
];
const states = {
  APPROVED: "承認済み",
  CANCELLED: "取消済み",
  PURCHASED: "購入済み",
  PENDING: "承認待ち",
  REJECTED: "却下",
  DRAFT: "下書き",
};
export async function purchases(
  root,
  { form, api, allRows, membership, can, linkedPurchase },
) {
  const view = "purchases";
  const accounts = can("accounts") ? await allRows("accounts") : [];
  const create = node("details");
  create.append(node("summary", "新規購入申請"));
  if (can("submit") && membership.phase === "ACTIVE") root.append(create);
  form(
    create,
    "購入するもの",
    [
      ["item", "商品"],
      ["quantity", "数量", "number"],
      ["store", "店舗"],
      ["estimate", "予定額（円）", "number"],
      ["purpose", "目的"],
    ],
    (b, k) => api(view, b, k),
  );
  const pending = await api("summary/pending");
  root.append(node("p", "承認待ち " + pending[0].count + "件"));
  const groups = new Map();
  for (const p of linkedPurchase
    ? [await api("purchases/" + encodeURIComponent(linkedPurchase))]
    : await allRows(view)) {
    const policy = JSON.parse(p.policy);
    const c = node("details");
    c.open = !!linkedPurchase;
    c.append(
      node(
        "summary",
        p.item + "　" + money(p.estimate) + "　" + states[p.status],
      ),
    );

    c.append(
      node("h2", p.item + "　" + money(p.estimate)),
      node(
        "p",
        (states[p.status] ?? p.status) + "　" + p.store + "　" + p.purpose,
      ),
      node("small", jst(p.created)),
    );
    const path = "purchases/" + p.id + "/",
      v = { expectedVersion: p.version };
    c.append(
      node(
        "p",
        "賛同 " +
          p.yes_count +
          "票／必要 " +
          p.required_count +
          "票（対象 " +
          p.eligible_count +
          "人）",
      ),
    );
    if (p.status === "PENDING" && p.yes_count >= p.required_count)
      c.append(
        node(
          "p",
          "必要票数に到達しました。資金予約が成立するまで購入を確定できません。",
        ),
      );
    if (p.status === "PENDING" && p.canVote && can("vote"))
      form(
        c,
        "投票",
        [
          ["decision", "判断", "", yn],
          ["comment", "コメント"],
        ],
        (b, k) =>
          api(path + "vote", { ...v, ...b, comment: b.comment || null }, k),
      );
    if (
      can("cancel") &&
      policy.cancel.includes(membership.id) &&
      ["APPROVED", "PENDING", "DRAFT"].includes(p.status)
    )
      form(
        c,
        "購入前の取消",
        [
          ["reason", "理由", "", reasons],
          ["note", "補足（その他の場合は必須）"],
        ],
        (b, k) => api(path + "cancel", { ...v, ...b, note: b.note || null }, k),
      );
    if (
      p.status === "APPROVED" &&
      can("complete") &&
      policy.complete.includes(membership.id)
    ) {
      const completion = form(
        c,
        "購入確定",
        [
          ["actualAmount", "実額（円）", "number"],
          [
            "paymentAccountId",
            "支払元",
            "",
            accounts
              .filter(
                (a) =>
                  a.id === policy.fund ||
                  (policy.reserveMode === "HOLD_ADVANCES" &&
                    a.id === policy.advance?.liability),
              )
              .map((a) => [
                a.id,
                (a.id === policy.fund ? "拠点払い · " : "個人立替 · ") + a.name,
              ]),
          ],
          ["occurredAt", "購入日時", "datetime-local"],
          ["file", "証憑", "file"],
        ],
        async (b, k) => {
          const { file, ...data } = b;
          const evidenceIds = file
            ? [(await api("evidence", file, k + "-file", true)).id]
            : [];
          await api(
            path + "complete",
            {
              ...v,
              ...data,
              paymentMethod:
                data.paymentAccountId === policy.fund ? "DIRECT" : "ADVANCE",
              occurredAt: instantJST(b.occurredAt),
              evidenceIds,
            },
            k,
          );
        },
      );
      completion.elements.namedItem("file").required = policy.evidenceRequired;
      if (policy.evidenceRequired)
        completion
          .querySelector("label:has(input[type=file])")
          .prepend("必須 · ");
    }
    if (p.reason)
      c.append(
        node(
          "p",
          "取消理由 " +
            (reasons.find(([v]) => v === p.reason)?.[1] ?? p.reason) +
            " " +
            (p.note ?? ""),
        ),
      );
    if (!groups.has(p.status)) {
      const group = node("article");
      group.append(node("h2", states[p.status]));
      groups.set(p.status, group);
      root.append(group);
    }
    groups.get(p.status).append(c);
  }
  if (!groups.size) root.append(node("p", "申請はまだありません。"));
}
