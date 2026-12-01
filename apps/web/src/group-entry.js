import { node, button, confirmAction } from "./ui.js";
export const phases = {
  DRAFT: "準備中",
  ACTIVE: "運用中",
  SETTLING: "精算中",
  CLOSED: "終了",
};
export function groupEntry(root, data, api, open, reload, target) {
  root.append(node("h2", data.name));
  for (const [title, rows] of [
    ["参加中", data.accounts.filter((a) => a.status === "ACTIVE")],
    ["承認待ち", data.accounts.filter((a) => a.status === "PENDING")],
    ["参加可能", data.accounts.filter((a) => !a.status && a.joinable)],
  ]) {
    if (!rows.length) continue;
    root.append(node("h3", title));
    for (const a of rows.sort(
      (x, y) => Number(y.binding === target) - Number(x.binding === target),
    )) {
      const card = node("article");
      const label =
        a.name || "名称非公開の会計 " + (data.accounts.indexOf(a) + 1);
      card.append(node("strong", label));
      if (a.status === "ACTIVE")
        card.append(
          node("p", phases[a.phase]),
          button("会計を開く", () => open(a.w)),
        );
      else if (!a.status)
        card.append(
          button("参加を申請", async () => {
            await api("group/join", { binding: a.binding });
            await reload();
          }),
        );
      else card.append(node("p", "オーナーの承認をお待ちください。"));
      root.append(card);
    }
  }
  if (!data.accounts.length)
    root.append(node("p", "このグループにはまだ会計がありません。"));
  if (
    data.accounts.some(
      (a) => a.status && !["ACTIVE", "PENDING"].includes(a.status),
    )
  )
    root.append(
      node("p", "参加できない会計があります。オーナーにお問い合わせください。"),
    );
  const start = button("新しい会計を作る", () => {
    start.remove();
    const f = node("form");
    root.append(f);
    const field = (label, tag, type) => {
      const l = node("label", label),
        i = node(tag);
      if (type) i.type = type;
      l.append(i);
      f.append(l);
      return i;
    };
    const name = field("会計名", "input", "text");
    name.required = true;
    name.maxLength = 100;
    name.focus();
    const kind = field("種類", "select");
    kind.add(new Option("通常会計", "REGULAR"));
    kind.add(new Option("期間限定会計", "PERIOD"));
    const begin = field("開始日", "input", "date"),
      end = field("終了日", "input", "date");
    const dates = () => {
      for (const d of [begin, end]) {
        d.parentElement.hidden = kind.value !== "PERIOD";
        d.required = !d.parentElement.hidden;
      }
    };
    kind.onchange = dates;
    dates();
    const publish = field(
      "グループの会計一覧に名称を公開",
      "input",
      "checkbox",
    );
    const submit = node("button", "会計を作成する");
    f.append(submit);
    let key = crypto.randomUUID();
    f.oninput = () => {
      key = crypto.randomUUID();
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const result = await api(
          "group/accounts",
          {
            name: name.value,
            kind: kind.value,
            start: begin.value,
            end: end.value,
            publish: publish.checked,
          },
          key,
        );
        await open(result.workspace);
      } catch (err) {
        document.getElementById("message").textContent = err.message;
      } finally {
        submit.disabled = false;
      }
    };
  });
  root.append(start);
  const details = node("details");
  details.append(node("summary", "既存会計をこのグループに接続"));
  let loaded = false;
  details.ontoggle = async () => {
    if (!details.open || loaded) return;
    loaded = true;
    try {
      const choices = await api("group/recover");
      if (!choices.length)
        details.append(node("p", "接続できる未連携会計はありません。"));
      for (const row of choices)
        details.append(
          button(row.name, async () => {
            if (
              await confirmAction("既存会計を接続", [
                row.name +
                  " を " +
                  data.name +
                  " に接続します。会員と帳簿は引き継がれます。",
              ])
            ) {
              await api("group/recover", { workspace: row.id });
              await reload();
            }
          }),
        );
    } catch (e) {
      loaded = false;
      document.getElementById("message").textContent = e.message;
    }
  };
  root.append(details);
}
