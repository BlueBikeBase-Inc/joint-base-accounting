import { node, button, money, table } from "./ui.js";
import { jp } from "./labels.ts";
export async function groupEntry(root, api, url, open) {
  const entry = url.searchParams.get("entry"),
    action = url.searchParams.get("action");
  const reload = () => groupEntry(root, api, url, open);
  const data = await api("onboard/entry/" + encodeURIComponent(entry));
  root.replaceChildren(node("h2", data.groupName));
  function field(box, label, tag = "input") {
    const wrap = node("label", label),
      input = node(tag);
    wrap.append(input);
    box.append(wrap);
    return input;
  }
  const instructions = node("article");
  async function challenge(kind, binding, description, submit, request) {
    const result = await api("onboard/challenge", {
      entry,
      kind,
      binding,
      request,
    });
    const command = "会計確認 " + result.code;
    instructions.replaceChildren(
      node("h3", "グループで本人確認"),
      node("p", description),
      node(
        "p",
        "10分以内に対象グループへ次の文を送り、受付後にこの画面で確定してください。",
      ),
      node("code", command),
      button("確認文をコピー", () => navigator.clipboard.writeText(command)),
      button("本人確認後に確定", async () => {
        try {
          await submit(result.id);
        } catch (err) {
          instructions.append(
            node(
              "p",
              "受付・期限・対象を確認してください。期限切れの場合は本人確認をやり直してください。",
            ),
          );
          throw err;
        }
      }),
    );
    instructions.scrollIntoView();
  }
  if (action === "help")
    root.append(
      node(
        "p",
        "代表者が作成を申請し、運営者の許可後に会計を作成します。メンバーは会計を選び、本人確認とオーナー承認を経て利用できます。",
      ),
    );
  function link(label, action) {
    const a = node("a", label);
    const target = new URL(url);
    target.searchParams.set("action", action);
    a.href = target.href;
    return a;
  }
  root.append(
    link("会計を作る", "create"),
    node("span", "　"),
    link("会計に参加する", "join"),
  );
  if (action === "create") {
    const box = node("article");
    root.append(box);
    box.append(node("h3", "会計の作成申請"));
    const name = field(box, "会計名"),
      purpose = field(box, "利用目的"),
      mode = field(box, "運用区分", "select");
    for (const [value, text] of [
      ["TRIAL", "試験運用"],
      ["LIVE", "実運用"],
    ]) {
      const o = node("option", text);
      o.value = value;
      mode.append(o);
    }
    const publish = field(box, "グループの参加案内で会計名を公開する");
    publish.type = "checkbox";
    box.append(
      button("作成申請の本人確認", () => {
        const body = {
          name: name.value.trim(),
          purpose: purpose.value.trim(),
          mode: mode.value,
          publish: publish.checked,
        };
        if (!body.name || !body.purpose)
          throw Error("会計名と利用目的を入力してください。");
        return challenge(
          "CREATE",
          null,
          body.name + " の作成を申請します。",
          async (proof) => {
            await api("onboard/request", { proof, ...body });
            await reload();
          },
        );
      }),
    );
    for (const r of data.requests) {
      const item = node("article");
      item.append(node("h3", r.name));
      if (r.w) item.append(button("初期設定を開く", () => open(r.w, "policy")));
      else if (r.approved)
        item.append(
          button("許可された会計を作成", () =>
            challenge(
              "CREATE",
              null,
              r.name + " の初代オーナーとして作成します。",
              async (proof) => {
                const out = await api("onboard/create", { proof, id: r.id });
                open(out.workspace, "policy");
              },
              r.id,
            ),
          ),
        );
      else
        item.append(
          node(
            "p",
            "運営者の許可待ちです。許可後、このリンクを開き直してください。",
          ),
        );
      root.append(item);
    }
  } else if (action !== "help") {
    root.append(node("h3", "会計を選んで参加"));
    const target = url.searchParams.get("account");
    let found = false;
    for (const [i, a] of data.accounts.entries()) {
      if (target && target !== a.binding) continue;
      found = true;
      const label = a.name ?? "会計 " + (i + 1),
        box = node("article");
      box.append(node("h3", label));
      if (a.status === "ACTIVE")
        box.append(button("会計を開く", () => open(a.w, "dashboard")));
      else if (a.status)
        box.append(
          node(
            "p",
            a.status === "PENDING"
              ? "承認待ちです。オーナーが確認すると利用できます。"
              : jp(a.status) + "です。オーナーにお問い合わせください。",
          ),
        );
      else
        box.append(
          button("参加申請の本人確認", () =>
            challenge(
              "JOIN",
              a.binding,
              label + " への参加を申請します。",
              async (proof) => {
                await api("onboard/join", { proof });
                await reload();
              },
            ),
          ),
        );
      root.append(box);
    }
    if (!found)
      root.append(
        node(
          "p",
          target
            ? "この参加リンクは終了しました。新しい案内を開いてください。"
            : "参加できる会計はまだありません。",
        ),
      );
  }
  root.append(instructions);
}
export async function viewer(root, api) {
  const [balances, monthly, recent] = await Promise.all(
    ["balance", "monthly", "recent"].map((k) => api("viewer/" + k)),
  );
  root.append(node("h2", "残高"));
  table(
    root,
    ["勘定", "帳簿残高", "使用可能"],
    balances.map((x) => [x.name, money(x.book), money(x.available)]),
  );
  root.append(node("h2", "今月の収支"));
  table(
    root,
    ["収益", "費用", "差引"],
    monthly.map((x) => [money(x.income), money(x.expense), money(x.net)]),
  );
  root.append(node("h2", "最近の取引"));
  table(
    root,
    ["日付", "種別", "仕訳額"],
    recent.map((x) => [x.day, jp(x.source), money(x.amount)]),
  );
}
