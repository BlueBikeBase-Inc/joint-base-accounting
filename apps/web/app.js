import { balances } from "./src/balances.jsx";
const by = (id) => document.getElementById(id);
const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
};
const money = (n) =>
  new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY" }).format(
    n,
  );
const jst = (d) =>
  new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(d));
let linkedPurchase = null;
let workspace = "",
  membership,
  me,
  page = "",
  generation = 0;
const titles = {
  dashboard: "資金残高",
  purchases: "購入申請",
  incomes: "収入登録",
  transactions: "取引履歴",
  "line-groups": "LINEグループ連携",
  policy: "承認ルール",
  members: "会員管理",
  "audit-logs": "監査履歴",
  reports: "月次集計",
  evidence: "証憑・照合",
  advances: "立替精算",
};
const states = {
  APPROVED: "承認済み",
  CANCELLED: "取消済み",
  PURCHASED: "購入済み",
  PENDING: "承認待ち",
  REJECTED: "却下",
  DRAFT: "下書き",
};
const errors = {
  INVALID_INPUT: "入力内容を確認してください。",
  MEMBERSHIP_NOT_APPROVED: "拠点の承認をお待ちください。",
  PERMISSION_DENIED: "この操作の権限がありません。",
  POLICY_UNCONFIGURED: "この拠点の運営ルールは未設定です。",
  VERSION_CONFLICT: "他の操作で更新されました。一覧を開き直してください。",
  EVIDENCE_REQUIRED: "利用できる証憑を添付してください。",
  APPROVAL_REQUIRED: "再承認が必要です。",
  INVALID_STATE_TRANSITION: "現在の状態では実行できません。",
};
async function api(path, body, key, raw = false) {
  const headers = { "X-Workspace-Id": workspace };
  if (body !== undefined) {
    headers["Idempotency-Key"] = key;
    headers["content-type"] = raw
      ? "application/octet-stream"
      : "application/json";
  }
  const response = await fetch("/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    const e = new Error(
      errors[data.error?.code] ?? data.error?.code ?? "通信エラー",
    );
    e.status = response.status;
    throw e;
  }
  return data;
}
function button(label, fn) {
  const b = node("button", label);
  b.type = "button";
  b.onclick = () =>
    Promise.resolve(fn()).catch((e) => (by("message").textContent = e.message));
  return b;
}
function form(container, title, fields, action) {
  const f = node("form");
  f.append(node("h2", title));
  const inputs = {};
  for (const [key, label, type = "text", choices] of fields) {
    const l = node("label", label),
      i = node(choices ? "select" : "input");
    if (choices) {
      for (const [v, n] of choices) {
        const o = node("option", n);
        o.value = v;
        i.append(o);
      }
    } else {
      i.type = type;
      if (type === "number") {
        i.min = 1;
        i.step = 1;
      }
      if (type === "file")
        i.accept = "image/png,image/jpeg,text/csv,application/pdf";
    }
    i.required = !["note", "comment", "file"].includes(key);
    l.append(i);
    f.append(l);
    inputs[key] = i;
  }
  const ok = node("button", "登録");
  ok.type = "submit";
  f.append(ok);
  container.append(f);
  let key = crypto.randomUUID();
  f.oninput = () => (key = crypto.randomUUID());
  f.onsubmit = async (e) => {
    e.preventDefault();
    ok.disabled = true;
    try {
      const data = Object.fromEntries(
        Object.entries(inputs).map(([k, i]) => [
          k,
          i.type === "number"
            ? Number(i.value)
            : i.type === "file"
              ? i.files[0]
              : i.value,
        ]),
      );
      await action(data, key);
      await refresh();
      by("message").textContent = "登録しました。";
    } catch (error) {
      by("message").textContent = error.message;
    } finally {
      ok.disabled = false;
    }
  };
}
function save(blob, name) {
  const url = URL.createObjectURL(blob),
    a = node("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function table(root, head, rows) {
  const t = node("table"),
    h = node("tr");
  head.forEach((x) => h.append(node("th", x)));
  t.append(h);
  for (const row of rows) {
    const tr = node("tr");
    row.forEach((x) => tr.append(node("td", x)));
    t.append(tr);
  }
  root.append(t);
}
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
async function render(root, view) {
  if (view === "dashboard") {
    root.dispose = balances(root, await api(view));
  } else if (view === "purchases") {
    form(
      root,
      "新規購入申請",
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
    for (const p of linkedPurchase
      ? [await api("purchases/" + encodeURIComponent(linkedPurchase))]
      : await api(view)) {
      const c = node("article");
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
      if (p.status === "PENDING")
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
      if (["APPROVED", "PENDING", "DRAFT"].includes(p.status))
        form(
          c,
          "購入前の取消",
          [
            ["reason", "理由", "", reasons],
            ["note", "補足（その他の場合は必須）"],
          ],
          (b, k) =>
            api(path + "cancel", { ...v, ...b, note: b.note || null }, k),
        );
      if (p.status === "APPROVED")
        form(
          c,
          "購入確定",
          [
            ["actualAmount", "実額（円）", "number"],
            [
              "paymentMethod",
              "支払方法",
              "",
              [
                ["DIRECT", "拠点から支払い"],
                ["ADVANCE", "個人立替"],
              ],
            ],
            ["paymentAccountId", "支払勘定ID"],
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
                occurredAt: new Date(b.occurredAt).toISOString(),
                evidenceIds,
              },
              k,
            );
          },
        );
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
      root.append(c);
    }
  } else if (view === "incomes") {
    form(
      root,
      "入金の記録",
      [
        ["description", "内容"],
        [
          "category",
          "区分",
          "",
          [
            ["売上", "売上"],
            ["会費", "会費"],
            ["その他", "その他"],
          ],
        ],
        ["amount", "金額（円）", "number"],
        ["paymentAccountId", "入金勘定ID"],
        ["incomeAccountId", "収益勘定ID"],
        ["occurredAt", "取引日時", "datetime-local"],
      ],
      (b, k) =>
        api(
          view,
          { ...b, occurredAt: new Date(b.occurredAt).toISOString() },
          k,
        ),
    );
  } else if (view === "transactions") {
    const recent = await api("summary/recent");
    if (recent.length)
      table(
        root,
        ["直近の取引日", "仕訳額"],
        recent.map((r) => [r.day, money(r.amount)]),
      );
    table(
      root,
      ["日時（日本時間）", "種類", "仕訳ID", "参照"],
      (await api(view)).map((e) => [jst(e.occurred), e.source, e.id, e.ref]),
    );
    form(
      root,
      "収入の訂正（逆仕訳）",
      [
        ["original", "元仕訳ID"],
        ["occurredAt", "訂正日時", "datetime-local"],
        ["reason", "訂正理由"],
      ],
      (b, k) =>
        api(
          "transactions/" + encodeURIComponent(b.original) + "/reverse",
          {
            reason: b.reason,
            occurredAt: new Date(b.occurredAt).toISOString(),
          },
          k,
        ),
    );
  } else if (view === "audit-logs") {
    table(
      root,
      ["日時", "操作", "実行者", "対象"],
      (await api(view)).map((e) => [jst(e.at), e.action, e.actor, e.target]),
    );
  } else if (view === "line-groups") {
    const choices = (await api("line-group-candidates")).map((x) => [x.g, x.g]);
    root.append(
      node(
        "p",
        "連携先のグループで /help を送信すると、10分間ここに候補が表示されます。",
      ),
    );
    if (choices.length)
      form(
        root,
        "グループを連携",
        [["groupId", "候補グループ", "", choices]],
        (b, k) => api(view, b, k),
      );
    const topics = [
      "purchase.submitted",
      "purchase.approved",
      "purchase.rejected",
      "purchase.cancelled",
      "purchase.completed",
      "journal.posted",
      "journal.reversed",
      "account.reconciled",
      "member.joined",
      "member.approve",
    ];
    for (const row of await api(view)) {
      const card = node("article");
      card.append(
        node("h2", row.g),
        node(
          "p",
          row.ended_at
            ? "解除済み"
            : row.departed
              ? "BOT退出・配信停止"
              : "連携中",
        ),
      );
      if (!row.ended_at) {
        const f = node("form"),
          scope = new Map(),
          events = new Map();
        for (const [title, keys, selected, map] of [
          [
            "グループ全員に公開",
            ["balance", "monthly", "recent", "pending"],
            JSON.parse(row.scopes),
            scope,
          ],
          ["通知するイベント", topics, JSON.parse(row.topics), events],
        ]) {
          f.append(node("h3", title));
          for (const k of keys) {
            const l = node("label", k),
              i = node("input");
            i.type = "checkbox";
            i.checked = selected.includes(k);
            l.prepend(i);
            f.append(l);
            map.set(k, i);
          }
        }
        const selected = (m) =>
          [...m].filter(([, i]) => i.checked).map(([k]) => k);
        f.append(
          button("設定を保存", async () => {
            await api(
              view + "/" + row.id + "/group-policy",
              {
                expectedVersion: row.version,
                scopes: selected(scope),
                topics: selected(events),
              },
              crypto.randomUUID(),
            );
            await show(view);
          }),
        );
        card.append(f);
        form(card, "連携を解除", [], (_, k) =>
          api(
            view + "/" + row.id + "/unbind",
            { expectedVersion: row.version },
            k,
          ),
        );
      }
      root.append(card);
    }
  } else if (view === "policy") {
    const current = await api("policy");
    const value = current?.policy ? JSON.parse(current.policy) : null;
    root.append(
      node("p", value ? "現在のルール版 " + value.version : "運営ルール未設定"),
    );
    form(
      root,
      "運営で合意した設定を適用",
      [["settings", "設定 JSON"]],
      (b, k) =>
        api(
          "policy",
          {
            policy: JSON.parse(b.settings),
            expectedVersion: value?.version ?? 0,
          },
          k,
        ),
    );
    if (value)
      root.querySelector("input").value = JSON.stringify({
        ...value,
        version: value.version + 1,
      });
  } else if (view === "members") {
    for (const m of await api("members")) {
      const c = node("article");
      c.append(node("p", m.id + "　" + m.role + "　" + m.status));
      if (m.status === "PENDING")
        form(
          c,
          "参加承認",
          [
            [
              "role",
              "権限",
              "",
              [
                ["VIEWER", "閲覧"],
                ["OPERATOR", "運営"],
              ],
            ],
          ],
          (b, k) =>
            api(
              "members/" + m.id + "/approve",
              { ...b, expectedVersion: m.version },
              k,
            ),
        );
      if (m.status === "PENDING")
        form(c, "参加を却下", [], (_, k) =>
          api("members/" + m.id + "/reject", { expectedVersion: m.version }, k),
        );
      if (m.status === "ACTIVE" && m.role !== "OWNER") {
        form(
          c,
          "権限変更",
          [
            [
              "role",
              "変更後の権限",
              "",
              [
                ["VIEWER", "閲覧"],
                ["OPERATOR", "運営"],
              ],
            ],
          ],
          (b, k) =>
            api(
              "members/" + m.id + "/role",
              { ...b, expectedVersion: m.version },
              k,
            ),
        );
        form(c, "退会処理", [], (_, k) =>
          api("members/" + m.id + "/leave", { expectedVersion: m.version }, k),
        );
      }
      if (m.status === "ACTIVE" && m.role !== "OWNER")
        form(c, "会員停止", [], (_, k) =>
          api(
            "members/" + m.id + "/suspend",
            { expectedVersion: m.version },
            k,
          ),
        );
      root.append(c);
    }
  } else if (view === "advances") {
    for (const d of await api("advances")) {
      const c = node("article");
      c.append(node("h2", money(d.amount)), node("p", "立替者 " + d.member));
      form(
        c,
        "精算を記帳",
        [["occurredAt", "精算日時", "datetime-local"]],
        (b, k) =>
          api(
            "transactions/" + d.e + "/settle",
            { occurredAt: new Date(b.occurredAt).toISOString() },
            k,
          ),
      );
      root.append(c);
    }
  } else if (view === "evidence") {
    form(root, "原本を保存", [["file", "原本", "file"]], async (b, k) => {
      if (!b.file) throw Error("ファイルを選択してください。");
      await api("evidence", b.file, k, true);
    });
    const files = await api("evidence");
    for (const f of files) {
      const c = node("article");
      c.append(
        node("p", f.id + "　" + f.verification),
        button("原本をダウンロード", async () => {
          const r = await fetch("/api/evidence/" + f.id, {
            headers: { "X-Workspace-Id": workspace },
          });
          if (!r.ok) throw Error("原本を取得できません。");
          save(await r.blob(), f.id);
        }),
      );
      root.append(c);
    }
    form(
      root,
      "CSV明細取込",
      [
        ["file", "共通書式のCSV", "file"],
        ["source", "取得元"],
        ["externalAccountId", "外部口座ID"],
      ],
      async (b, k) => {
        if (!b.file) throw Error("CSVを選択してください。");
        const file = await api("evidence", b.file, k + "-file", true);
        await api(
          "imports",
          {
            source: b.source,
            externalAccountId: b.externalAccountId,
            evidenceId: file.id,
            csv: await b.file.text(),
          },
          k,
        );
      },
    );
    const items = await api("statements");
    table(
      root,
      ["明細ID", "取引先", "金額"],
      items.map((i) => [i.id, i.merchant, money(i.amount)]),
    );
    form(
      root,
      "入出金と仕訳の照合",
      [
        ["statementId", "明細ID"],
        ["entryId", "仕訳ID"],
        ["fundAccountId", "資金勘定ID"],
        ["matchedAmount", "割当額", "number"],
        ["basis", "照合根拠"],
      ],
      (b, k) => api("matches", b, k),
    );
    form(
      root,
      "実残高の照合",
      [
        ["accountId", "資金勘定ID"],
        ["asOf", "照合時点", "datetime-local"],
        ["actualBalance", "実残高（円）"],
        ["evidenceId", "根拠の証憑ID"],
        ["reason", "確認内容"],
      ],
      (b, k) =>
        api(
          "reconciliations",
          {
            ...b,
            actualBalance: Number(b.actualBalance),
            asOf: new Date(b.asOf).toISOString(),
          },
          k,
        ),
    );
  } else if (view === "reports") {
    const input = node("input");
    input.type = "month";
    input.value = new Date(Date.now() + 32400000).toISOString().slice(0, 7);
    const monthTotal = await api("summary/monthly?month=" + input.value);
    root.append(
      node(
        "p",
        "今月の収入 " +
          money(monthTotal[0].income) +
          "　費用 " +
          money(monthTotal[0].expense),
      ),
    );
    const output = node("section");
    root.append(
      input,
      button("表示", async () => {
        output.replaceChildren();
        table(
          output,
          ["勘定", "借貸", "金額"],
          (await api("reports/monthly?month=" + input.value)).map((r) => [
            r.account,
            r.side,
            money(r.amount),
          ]),
        );
      }),
      button("CSVダウンロード", async () => {
        let offset = 0;
        const chunks = [];
        for (;;) {
          const r = await fetch(
            "/api/exports/transactions.csv?month=" +
              input.value +
              "&limit=100&offset=" +
              offset,
            { headers: { "X-Workspace-Id": workspace } },
          );
          if (!r.ok) throw Error("CSVを取得できません。");
          const text = await r.text(),
            lines = text.split("\r\n");
          chunks.push(offset ? lines.slice(1).join("\r\n") : text);
          if (lines.length <= 100) break;
          offset += 100;
        }
        save(
          new Blob(["\uFEFF", chunks.filter(Boolean).join("\r\n")], {
            type: "text/csv",
          }),
          input.value + ".csv",
        );
      }),
      output,
    );
  }
}
async function show(view) {
  by("content").firstElementChild?.dispose?.();
  page = view;
  const current = ++generation;
  by("title").textContent = titles[view];
  by("message").textContent = "";
  by("content").replaceChildren();
  const root = node("div");
  try {
    await render(root, view);
    if (current === generation) by("content").replaceChildren(root);
    else root.dispose?.();
  } catch (e) {
    if (current === generation) by("message").textContent = e.message;
  }
}
async function refresh() {
  me = await api("me");
  const locationURL = new URL(location.href);
  const target = locationURL.searchParams.get("screen"),
    binding = locationURL.searchParams.get("b");
  if (target || binding) {
    if (!target || !Object.hasOwn(titles, target))
      throw Error("画面リンクが無効です。");
    if (binding) {
      const notice = locationURL.searchParams.get("notice");
      const route = await api(
        "portal/" +
          encodeURIComponent(binding) +
          (notice ? "?notice=" + encodeURIComponent(notice) : ""),
      );
      linkedPurchase = target === "purchases" ? route.purchaseId : null;
      workspace = route.workspace;
    }
    page = target;
    history.replaceState(null, "", location.pathname);
  }
  const selector = by("workspace");
  selector.replaceChildren();
  for (const m of me.memberships) {
    const option = node("option", m.w + " · " + m.status);
    option.value = m.w;
    selector.append(option);
  }
  if (!me.memberships.some((m) => m.w === workspace))
    workspace = me.memberships[0]?.w ?? "";
  selector.value = workspace;
  selector.hidden = !workspace;
  selector.onchange = () => {
    linkedPurchase = null;
    workspace = selector.value;
    page = "";
    refresh().catch((e) => (by("message").textContent = e.message));
  };
  membership = me.memberships.find((m) => m.w === workspace);
  by("nav").replaceChildren();
  by("content").replaceChildren();
  if (membership?.status !== "ACTIVE") {
    by("title").textContent = "拠点参加";
    if (membership)
      by("content").append(node("p", "会員状態　" + membership.status));
    form(by("content"), "参加申請", [["w", "拠点ID"]], async (b, k) => {
      workspace = b.w;
      await api("members/join", {}, k);
    });
    return;
  }
  for (const [key, title] of Object.entries(titles))
    if (
      membership.role === "OWNER" ||
      !["line-groups", "policy", "members", "audit-logs"].includes(key)
    )
      by("nav").append(
        button(title, () => {
          linkedPurchase = null;
          return show(key);
        }),
      );
  await show(page || "dashboard");
}
let sdkReady;
function initLIFF() {
  return (sdkReady ??= (async () => {
    const config = await (await fetch("/config.json")).json();
    if (!config.liffId) return false;
    if (!window.liff) {
      const sdk = node("script");
      sdk.src = "https://static.line-scdn.net/liff/edge/2/sdk.js";
      await new Promise((ok, no) => {
        sdk.onload = ok;
        sdk.onerror = no;
        document.head.append(sdk);
      });
    }
    await window.liff.init({ liffId: config.liffId });
    return true;
  })());
}
async function start() {
  try {
    await initLIFF();
    await refresh();
  } catch (e) {
    if (e.status !== 401) {
      by("message").textContent = e.message;
      return;
    }
    by("content").append(
      button("LINEでログイン", async () => {
        if (!(await initLIFF())) throw Error("LINEログインの設定が必要です。");
        if (!window.liff.isLoggedIn()) {
          window.liff.login();
          return;
        }
        await api(
          "auth/line",
          { idToken: window.liff.getIDToken() },
          crypto.randomUUID(),
        );
        await refresh();
      }),
    );
  }
}
start();
