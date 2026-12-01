import { node, button, confirmAction } from "./ui.js";
export const modeLabel = (mode) =>
  ({ TRIAL: "試験運用", LIVE: "実運用", UNCLASSIFIED: "区分未設定" })[mode];
export async function platformPage(root, api, form) {
  root.append(node("p", "拠点の発行・利用状態を管理します。"));
  form(
    root,
    "新しい拠点を作成",
    [
      ["name", "団体名"],
      [
        "mode",
        "運用区分",
        "",
        [
          ["", "選択してください"],
          ["TRIAL", "試験運用"],
          ["LIVE", "実運用"],
        ],
      ],
    ],
    (b, key) => api("platform/workspaces", b, key),
  );
  const limits = await api("onboard/limits");
  const box = node("details");
  box.append(node("summary", "グループ導入の利用枠"));
  root.append(box);
  const fields = [
    ["workspaces", "拠点数の上限"],
    ["per_group", "グループごとの会計上限（最大10）"],
    ["groups", "グループ数の上限"],
    ["members", "拠点ごとの会員上限"],
  ];
  const limitsForm = form(
    box,
    "導入枠を変更",
    [
      ...fields.map(([key, label]) => [key, label, "number"]),
      [
        "representatives",
        "作成申請の許可対象",
        "",
        [
          ["0", "運営者のみ"],
          ["1", "個別許可した代表者を含む"],
        ],
      ],
    ],
    (b) =>
      api("onboard/limits", {
        ...b,
        version: limits.version,
        representatives: b.representatives === "1",
      }),
  );
  for (const [k] of fields) {
    limitsForm.elements[k].min = 0;
    limitsForm.elements[k].value = limits[k];
  }
  limitsForm.elements.per_group.max = 10;
  limitsForm.elements.representatives.value = String(limits.representatives);
  for (const r of await api("onboard/requests")) {
    const identity = node("details");
    identity.append(
      node("summary", "申請者の本人照合"),
      node("code", r.applicantId),
    );
    root.append(identity);
    form(root, r.name + " の作成を許可", [], () =>
      api("onboard/approve", { id: r.id }),
    );
    root.append(
      node(
        "p",
        [
          r.groupName,
          r.applicant ?? "LINE確認済みの申請者",
          r.purpose,
          modeLabel(r.mode),
        ].join(" ・ "),
      ),
    );
  }
  for (const ws of await api("platform/workspaces")) {
    const card = node("article");
    card.append(
      node("h2", ws.name),
      node(
        "p",
        [
          modeLabel(ws.mode),
          ws.enabled ? "利用中" : "停止中",
          ws.created?.slice(0, 10),
        ]
          .filter(Boolean)
          .join(" ・ "),
      ),
    );
    form(
      card,
      ws.name + (ws.enabled ? " の利用を停止" : " の利用を再開"),
      [],
      (_, key) =>
        api(
          "platform/workspaces/" + encodeURIComponent(ws.id) + "/status",
          { expectedVersion: ws.version, enabled: !ws.enabled },
          key,
        ),
    );
    root.append(card);
  }
}
export function codeButton(root, api, kind, workspace) {
  const box = node("div");
  const issue = button(
    kind === "LINK" ? "LINE連携コードを発行" : "参加招待を発行",
    async () => {
      issue.disabled = true;
      try {
        const { code } = await api(
          "access-codes",
          { kind },
          crypto.randomUUID(),
        );
        if (!code) {
          box.textContent =
            "発行済みです。コードを紛失した場合は再発行してください。";
          return;
        }
        const text =
          kind === "LINK" ? "会計連携 " + code : workspace + " / " + code;
        box.replaceChildren(
          node(
            "p",
            kind === "LINK"
              ? "10分以内に発行者本人が対象のグループへ送信してください。"
              : "参加者に拠点IDと招待コードを個別に伝えてください。有効期限は10分です。",
          ),
          node("code", text),
          button("コピー", async () => {
            await navigator.clipboard.writeText(text);
          }),
        );
      } finally {
        issue.disabled = false;
      }
    },
  );
  root.append(issue, box);
}
export async function linkPanel(root, api, workspace, refresh) {
  root.append(node("h2", "LINEグループを連携"));
  codeButton(root, api, "LINK", workspace.w);
  root.append(button("受付状態を更新", refresh));
  for (const row of await api("access-codes")) {
    const c = node("article"),
      route = "access-codes/" + encodeURIComponent(row.id) + "/";
    c.append(
      node(
        "h3",
        row.state === "RECEIVED" ? "グループ受付済み" : "グループの受付待ち",
      ),
    );
    const post = (op) =>
      api(
        route + op,
        op === "confirm" ? { name: row.name } : {},
        crypto.randomUUID(),
      );
    if (row.state === "RECEIVED") {
      if (row.name === null)
        c.append(
          node(
            "p",
            "グループ名を取得する前に対象を確認してください（…" +
              row.g.slice(-8) +
              "）。",
          ),
          button("グループ名を確認", async () => {
            await post("inspect");
            await refresh();
          }),
        );
      else {
        const name =
          row.name || "グループ名を取得できません（…" + row.g.slice(-8) + "）";
        c.append(
          node("p", workspace.name + " / " + name),
          button("このグループとの連携を確定", async () => {
            if (
              (await confirmAction("連携", [
                workspace.name,
                modeLabel(workspace.mode),
                name,
              ])) &&
              c.isConnected
            ) {
              await post("confirm");
              await refresh();
            }
          }),
        );
      }
    }
    c.append(
      button("コードを取消", async () => {
        await post("cancel");
        await refresh();
      }),
    );
    root.append(c);
  }
}
