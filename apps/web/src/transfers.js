import { node, button, money, jst } from "./ui.js";
import { jp, instantJST } from "./labels.ts";
export async function transferScreen(
  root,
  { form, api, allRows, membership, can, linked, navigate },
) {
  const funds = (can("accounts") ? await allRows("accounts") : []).filter(
    (x) => x.kind === "FUND",
  );
  if (can("requests"))
    root.append(button("購入申請へ", () => navigate("purchases")));
  const sources = funds.filter((f) => f.transferConfigured);
  if (can("transfer-submit") && funds.length >= 2 && sources.length) {
    const options = [
      ["", "選んでください"],
      ...funds.map((f) => [f.id, f.name]),
    ];
    form(
      root,
      "資金移動を申請",
      [
        [
          "src",
          "移動元",
          "",
          [["", "選んでください"], ...sources.map((f) => [f.id, f.name])],
        ],
        ["dst", "移動先", "", options],
        ["amount", "移動額（円）", "number"],
        ["planned", "移動予定日", "date"],
        ["purpose", "目的"],
        ["note", "メモ"],
      ],
      (b, k) => api("transfers", b, k),
    );
  } else
    root.append(
      node(
        "p",
        funds.length >= 2
          ? "資金移動ルールが未設定です。オーナーが「承認ルール」で移動元ごとに設定してください。"
          : "移動には有効な資金勘定が2つ必要です。",
      ),
    );
  root.append(node("h2", "移動申請・承認"));
  const rows = linked
    ? [await api("transfers/" + encodeURIComponent(linked))]
    : await allRows("transfers");
  if (!rows.length) root.append(node("p", "移動申請はありません。"));
  for (const t of rows) {
    const d = node("details"),
      p = JSON.parse(t.policy),
      route = "transfers/" + encodeURIComponent(t.id) + "/";
    d.open = !!linked;
    d.append(
      node(
        "summary",
        t.srcName +
          " → " +
          t.dstName +
          "　" +
          money(t.amount) +
          "　" +
          jp(t.status),
      ),
      node("h3", t.purpose),
      node("p", "申請 " + jst(t.created) + "　予定日 " + t.planned),
      node("p", t.note),
      node(
        "p",
        "賛同 " +
          t.yesCount +
          "／" +
          p.required +
          "票　反対 " +
          t.noCount +
          "票　予約 " +
          money(t.status === "APPROVED" ? t.amount : 0),
      ),
    );
    for (const v of JSON.parse(t.votes))
      d.append(
        node(
          "small",
          jst(v.at) + "　" + (v.decision === "YES" ? "賛同" : "反対") + "　",
        ),
      );
    if (t.entryTime)
      d.append(
        node("p", "実行日時　" + jst(t.entryTime) + "　実行者 " + t.executor),
      );
    if (t.reason) d.append(node("p", "取消理由　" + t.reason));
    const submit = (op, b, k) =>
      api(route + op, { ...b, expectedVersion: t.version }, k);
    if (
      t.status === "PENDING" &&
      !t.voted &&
      p.eligible.includes(membership.id)
    )
      form(
        d,
        "移動の投票",
        [
          [
            "decision",
            "判断",
            "",
            [
              ["", "選んでください"],
              ["YES", "賛同"],
              ["NO", "反対"],
            ],
          ],
        ],
        (b, k) => submit("vote", b, k),
      );
    if (
      t.status === "APPROVED" &&
      can("transfer-execute") &&
      p.execute.includes(membership.id)
    ) {
      d.append(
        node(
          "p",
          "実際の入出金を済ませた後に記帳してください。金額を変更する場合は再申請が必要です。",
        ),
      );
      const files = can("documents") ? await allRows("evidence") : [];
      const f = form(
        d,
        "資金移動の実行記録",
        [
          ["actualAmount", "実際の移動額（円）", "number"],
          ["occurredAt", "実行日時（日本時間）", "datetime-local"],
          [
            "evidenceIds",
            "証憑",
            "multiple",
            files.map((x) => [x.id, jst(x.created) + " " + x.mime]),
          ],
        ],
        (b, k) =>
          submit("execute", { ...b, occurredAt: instantJST(b.occurredAt) }, k),
      );
      f.elements.evidenceIds.required = p.evidenceRequired;
    }
    if (
      ["PENDING", "APPROVED"].includes(t.status) &&
      can("transfer-cancel") &&
      p.cancel.includes(membership.id)
    )
      form(d, "移動の取消", [["reason", "取消理由"]], (b, k) =>
        submit("cancel", b, k),
      );
    if (t.entry)
      d.append(
        button("確定仕訳を見る", () =>
          navigate("transactions", { entry: t.entry, day: t.entryDay }),
        ),
      );
    root.append(d);
  }
}
export async function transferRules(root, { form, api, members, accounts }) {
  const rules = await api("transfer-rules"),
    choices = members
      .filter((x) => x.status === "ACTIVE" && x.role !== "VIEWER")
      .map((x) => [x.id, x.label]);
  const flags = [
    ["", "選んでください"],
    ["yes", "はい"],
    ["no", "いいえ"],
  ];
  for (const fund of accounts.filter((x) => x.kind === "FUND")) {
    const row = rules.find((x) => x.fund === fund.id),
      p = row ? JSON.parse(row.policy) : {};
    const d = node("details");
    d.append(
      node(
        "summary",
        fund.name + "からの移動ルール　" + (row ? "設定済み" : "未設定"),
      ),
    );
    const f = form(
      d,
      "移動ルール設定",
      [
        ["eligible", "投票できる会員", "multiple", choices],
        ["required", "移動の承認票数", "number"],
        [
          "noVote",
          "反対票の扱い",
          "",
          [
            ["", "選んでください"],
            ["RECORD_ONLY", "記録のみ（購入と同じ）"],
            ["REJECT_WHEN_IMPOSSIBLE", "必要票に届かなくなったら否決"],
          ],
        ],
        ["self", "自己投票を許可", "", flags],
        ["execute", "記帳できる会員", "multiple", choices],
        ["cancel", "取消できる会員", "multiple", choices],
        ["evidenceRequired", "実行時に証憑が必要", "", flags],
      ],
      (b, k) =>
        api(
          "transfer-rules",
          {
            src: fund.id,
            expectedVersion: row?.version ?? 0,
            policy: {
              ...b,
              self: b.self === "yes",
              evidenceRequired: b.evidenceRequired === "yes",
            },
          },
          k,
        ),
    );
    for (const [key, v] of Object.entries(p)) {
      const el = f.elements.namedItem(key);
      if (!el) continue;
      if (Array.isArray(v)) {
        for (const o of el.options) o.selected = v.includes(o.value);
      } else el.value = typeof v === "boolean" ? (v ? "yes" : "no") : v;
    }
    root.append(d);
  }
}
