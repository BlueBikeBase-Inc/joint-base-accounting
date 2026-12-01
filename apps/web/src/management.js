import { node } from "./ui.js";
import { phases } from "./group-entry.js";
export async function manageAccount(root, api, form, home, member) {
  const life = await api("lifecycle");
  root.append(
    node("h2", phases[life.phase]),
    node(
      "p",
      life.kind === "PERIOD"
        ? life.start_day + " 〜 " + life.end_day
        : "通常会計",
    ),
  );
  const labels = {
    purchases: "購入申請",
    transfers: "資金移動",
    advances: "立替",
    reservations: "予約",
    balances: "残高のある資金・負債勘定",
    exchanges: "会計間精算",
  };
  for (const [k, v] of Object.entries(life.blockers))
    if (v) root.append(node("p", labels[k] + "　" + v + "件"));
  const { rows, targets } = await api("settlements");
  const accounts = await api("accounts");
  const funds = accounts
    .filter((x) => x.kind === "FUND")
    .map((x) => [x.id, x.name]);
  if (
    life.phase !== "CLOSED" &&
    life.phase !== "DRAFT" &&
    targets.length &&
    funds.length
  ) {
    const panel = node("details");
    panel.append(node("summary", "別の会計へ資金を移す"));
    root.append(panel);
    panel.append(
      node(
        "p",
        "同じ会計主体の資金移動として両方の帳簿に記録します。新たな収益・費用は計上しません。",
      ),
    );
    const f = form(
      panel,
      "内部振替を申し込む",
      [
        ["binding", "受取会計", "", targets.map((x) => [x.binding, x.name])],
        ["fund", "支払元", "", funds],
        ["destinationFund", "受取勘定", "", [["", "受取側が選択"]]],
        ["principal", "開始資金の返還額（円）", "number"],
        ["surplus", "その他の移動額（円）", "number"],
        ["note", "摘要"],
        ["entity", "双方が所属する会計主体名"],
        [
          "consent",
          "会計主体の確認",
          "",
          [
            ["", "選択してください"],
            ["yes", "同じ会計主体の内部振替です"],
          ],
        ],
      ],
      (b, k) =>
        api(
          "settlements",
          { ...b, sameEntity: b.consent === "yes", classification: "INTERNAL" },
          k,
        ),
    );
    const dest = f.elements.destinationFund;
    const sync = () => {
      const list = JSON.parse(
        targets.find((t) => t.binding === f.elements.binding.value)?.ownFunds ||
          "null",
      );
      dest.replaceChildren();
      dest.parentElement.hidden = !list;
      dest.required = !!list;
      for (const item of list ?? [{ id: "", name: "受取側が選択" }])
        dest.add(new Option(item.name, item.id));
    };
    f.elements.binding.onchange = sync;
    sync();
    for (const k of ["principal", "surplus"]) {
      f.elements[k].min = 0;
      f.elements[k].value = "0";
    }
  }
  for (const row of rows) {
    const card = node("article");
    card.append(
      node("h3", row.note),
      node("p", row.src_name + " → " + row.dst_name + " ・ " + row.entity_name),
      node(
        "p",
        (row.outgoing ? "支払い" : "受け取り") +
          " ・ " +
          {
            PENDING: "同意待ち",
            POSTED: "記帳済み",
            REVERSED: "取消済み",
            CANCELLED: "申込取消",
          }[row.status],
      ),
      node(
        "p",
        "元本返還 " + row.principal + "円／その他 " + row.surplus + "円",
      ),
    );
    root.append(card);
    if (row.status === "PENDING" && !row.outgoing)
      form(
        card,
        "内部振替を受け入れる",
        [
          ["fund", "受取勘定", "", funds],
          [
            "consent",
            "会計主体の確認",
            "",
            [
              ["", "選択してください"],
              ["yes", row.entity_name + " 内の資金移動であると確認"],
            ],
          ],
        ],
        (b, k) =>
          api(
            "settlements/" + row.id + "/accept",
            { ...b, entity: row.entity_name, sameEntity: b.consent === "yes" },
            k,
          ),
      );
    if (row.status === "PENDING")
      form(card, "申込を取り消す", [], (_, k) =>
        api("settlements/" + row.id + "/cancel", {}, k),
      );
    if (row.status === "POSTED" && !row.outgoing && !row.reverse_of)
      form(card, "逆仕訳を申し込む", [["note", "取消理由"]], (b, k) =>
        api(
          "settlements/" + row.id + "/reverse",
          { ...b, entity: row.entity_name, sameEntity: true },
          k,
        ),
      );
  }
  if (life.phase === "CLOSED") {
    root.append(node("p", "終了した会計です。帳簿と証憑は閲覧できます。"));
    return;
  }
  if (life.phase !== "SETTLING")
    form(root, "精算を始める", [], () =>
      api("lifecycle", { state: "SETTLING", version: life.version }),
    );
  else if (Object.values(life.blockers).every((n) => !n))
    form(root, "会計を終了する", [], () =>
      api("lifecycle", { state: "CLOSED", version: life.version }),
    );
}
