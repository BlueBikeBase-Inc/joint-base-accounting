import { calendar } from "./src/calendar.js";
import { manageAccount } from "./src/management.js";
import { groupEntry, phases } from "./src/group-entry.js";
import {
  beginGroupLaunch,
  resolveGroupLaunch,
  initLIFF,
} from "./src/session.js";
import { purchases } from "./src/purchases.js";
import { evidence } from "./src/evidence.js";
import {
  by,
  node,
  money,
  jst,
  button,
  confirmAction,
  table,
  save,
} from "./src/ui.js";
import { policyForm } from "./src/policy.js";
import { createClient } from "./src/client.ts";
import { jp, yen, instantJST, localJST } from "./src/labels.ts";
import { incomeFields } from "./src/income.ts";
import { balances } from "./src/balances.jsx";
import { transferScreen, transferRules } from "./src/transfers.js";
let linkedPurchase = null,
  linkedTransfer = null;
let workspace = "",
  membership,
  me,
  page = "",
  generation = 0;
const titles = {
  management: "精算・終了",
  dashboard: "ホーム",
  more: "その他",
  purchases: "購入申請",
  transfers: "資金移動",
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
const api = createClient(() => workspace);
async function pages(api, route) {
  const rows = [];
  for (let offset = 0; ; offset += 100) {
    const batch = await api(route + "?limit=100&offset=" + offset);
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
}
function form(container, title, fields, action) {
  const f = node("form");
  f.append(node("h2", title));
  const inputs = {};
  for (const [key, label, type = "text", choices] of fields) {
    const l = node("label", label),
      i = node(choices ? "select" : "input");
    i.name = key;
    i.setAttribute("aria-label", label);
    if (choices) {
      i.multiple = type === "multiple";
      for (const [v, n] of choices) {
        const o = node("option", n);
        o.value = v;
        i.append(o);
      }
    } else {
      i.type = type;
      if (type === "datetime-local") i.value = localJST();
      if (type === "number") {
        i.min = 1;
        i.step = 1;
        i.max = Number.MAX_SAFE_INTEGER;
      }
      if (type === "file")
        i.accept = "image/png,image/jpeg,text/csv,application/pdf";
    }
    i.required = !["note", "comment", "file"].includes(key);
    l.append(i);
    f.append(l);
    inputs[key] = i;
  }
  const context = workspace;
  const ok = node("button", "確認する");
  ok.type = "submit";
  f.append(ok);
  if (membership?.phase !== "CLOSED") container.append(f);
  let key = crypto.randomUUID(),
    busy = false,
    confirmed = null;
  f.oninput = () => {
    f.dataset.dirty = "true";
    key = crypto.randomUUID();
    confirmed = null;
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (busy || workspace !== context) return;
    const data = Object.fromEntries(
      Object.entries(inputs).map(([k, i]) => [
        k,
        i.type === "number"
          ? Number(i.value)
          : i.type === "file"
            ? i.files[0]
            : i.multiple
              ? [...i.selectedOptions].map((o) => o.value)
              : i.value,
      ]),
    );
    if (
      Object.values(inputs).some(
        (i) => i.type === "number" && !Number.isSafeInteger(Number(i.value)),
      )
    ) {
      by("message").textContent = "整数で入力してください。";
      return;
    }
    const details = Object.entries(inputs).map(
      ([k, i]) =>
        i.labels[0].firstChild.textContent +
        "：" +
        (i.tagName === "SELECT"
          ? [...i.selectedOptions].map((x) => x.textContent).join("・")
          : (i.files?.[0]?.name ?? i.value)),
    );
    busy = true;
    ok.disabled = true;
    try {
      if (!confirmed && !(await confirmAction(title, details))) return;
      confirmed ??= data;
      if (context !== workspace || !f.isConnected) return;
      for (const i of Object.values(inputs)) i.disabled = true;
      ok.textContent = "送信中…";
      await action(confirmed, key);
      if (!f.isConnected) return;
      f.oninput = null;
      ok.textContent = "登録済み";
      if (page === "incomes") {
        page = "dashboard";
        history.replaceState(
          { workspace, view: "dashboard" },
          "",
          location.pathname + "?screen=dashboard",
        );
      }
      await refresh();
      by("message").textContent = "登録しました。";
    } catch (error) {
      if (!f.isConnected || context !== workspace) return;
      by("message").textContent =
        error instanceof TypeError
          ? "通信に失敗しました。同じ内容で再送できます。"
          : error.message;
      ok.textContent = "再試行";
    } finally {
      for (const i of Object.values(inputs)) i.disabled = false;
      busy = false;
      if (ok.textContent !== "登録済み") ok.disabled = false;
    }
  };
  return f;
}
async function render(root, view, workspace) {
  const api = createClient(() => workspace),
    allRows = (route) => pages(api, route);
  if (view === "management")
    return manageAccount(root, api, form, me, membership);
  if (view === "dashboard") {
    if (membership.role !== "OWNER") {
      if (membership.permissions.includes("overview")) {
        const [balance, monthly, recent] = await Promise.all(
          ["balance", "monthly", "recent"].map((k) => api("viewer/" + k)),
        );
        table(
          root,
          ["勘定", "残高", "使用可能"],
          balance.map((x) => [x.name, money(x.book), money(x.available)]),
        );
        table(
          root,
          ["収益", "費用", "差引"],
          monthly.map((x) => [money(x.income), money(x.expense), money(x.net)]),
        );
        table(
          root,
          ["日付", "取引", "金額"],
          recent.map((x) => [x.day, jp(x.source), money(x.amount)]),
        );
      } else
        root.append(node("p", "許可された操作をメニューから選んでください。"));
      return;
    }
    const [funds, pending, monthly, recent] = await Promise.all([
      api(view),
      api("summary/pending"),
      api("summary/monthly"),
      api("summary/recent"),
    ]);
    root.dispose = balances(
      root,
      funds,
      pending[0],
      monthly[0],
      recent,
      navigate,
    );
  } else if (view === "more") {
    for (const [category, items] of [
      ["会計・帳簿", ["incomes", "reports", "advances"]],
      ["証憑・照合", ["evidence"]],
      ["会計管理", ["members", "policy", "management"]],
      ["LINE・通知", ["line-groups"]],
      ["監査", ["audit-logs"]],
    ]) {
      const available = items.filter(allowed);
      if (!available.length) continue;
      const section = node("article");
      section.append(node("h2", category));
      for (const key of available)
        section.append(button(titles[key], () => navigate(key)));
      root.append(section);
    }
  } else if (view === "purchases") {
    if (allowed("transfers"))
      root.append(button("資金移動の申請・承認", () => navigate("transfers")));
    await purchases(root, {
      form,
      api,
      allRows,
      membership,
      can,
      linkedPurchase: linkedPurchase || history.state?.focus?.id,
    });
  } else if (view === "transfers") {
    await transferScreen(root, {
      form,
      api,
      allRows,
      membership,
      can,
      linked: linkedTransfer || history.state?.focus?.id,
      navigate,
    });
  } else if (view === "incomes") {
    const accounts = await allRows("income/accounts"),
      fields = incomeFields(accounts);
    if (!fields) {
      root.append(
        node(
          "p",
          "入金先または収益科目が設定されていません。オーナーに確認してください。",
        ),
      );
      return;
    }
    root.append(
      node(
        "p",
        "区分は受領の目的、収益科目は帳簿の分類です。借入・預り金・資金移動はここで登録できません。",
      ),
    );
    form(root, "入金の記録", fields, (b, k) =>
      api(view, { ...b, occurredAt: instantJST(b.occurredAt) }, k),
    );
  } else if (view === "transactions") {
    await calendar(root, {
      api,
      form,
      allRows,
      navigate,
      focus: history.state?.focus,
    });
  } else if (view === "audit-logs") {
    table(
      root,
      ["日時", "操作", "実行者", "対象"],
      (await api(view)).map((e) => [jst(e.at), e.action, e.actor, e.target]),
    );
  } else if (view === "line-groups") {
    const topics = [
      "workspace.created",
      "transfer.submitted",
      "transfer.approved",
      "transfer.rejected",
      "transfer.executed",
      "transfer.cancelled",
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
        node("h2", row.name || "LINEグループ"),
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
          events = new Map();
        for (const [title, keys, selected, map] of [
          ["通知するイベント", topics, JSON.parse(row.topics), events],
        ]) {
          f.append(node("h3", title));
          for (const k of keys) {
            const l = node("label", jp(k)),
              i = node("input");
            i.type = "checkbox";
            i.checked = selected.includes(k);
            l.prepend(i);
            f.append(l);
            map.set(k, i);
          }
        }
        const publishLabel = node("label", "参加案内・会計選択で会計名を公開");
        const nameVisible = node("input");
        nameVisible.type = "checkbox";
        nameVisible.checked = !!row.publishName;
        publishLabel.prepend(nameVisible);
        f.append(publishLabel);
        const selected = (m) =>
          [...m].filter(([, i]) => i.checked).map(([k]) => k);
        const submit = node("button", "公開・通知設定を確認");
        submit.type = "submit";
        f.append(submit);
        let requestKey = crypto.randomUUID();
        f.oninput = () => (requestKey = crypto.randomUUID());
        f.onsubmit = async (e) => {
          e.preventDefault();
          if (submit.disabled) return;
          submit.disabled = true;
          const scopes = JSON.parse(row.scopes),
            topics = selected(events);
          try {
            if (
              !(await confirmAction("公開・通知設定", [
                "会計名：" + (nameVisible.checked ? "公開" : "非公開"),
                "通知：" + (topics.map(jp).join("、") || "なし"),
              ])) ||
              !f.isConnected
            )
              return;
            await api(
              view + "/" + row.id + "/group-policy",
              {
                expectedVersion: row.version,
                scopes,
                topics,
                publishName: nameVisible.checked,
              },
              requestKey,
            );
            if (f.isConnected) await show(view);
          } catch (error) {
            by("message").textContent = error.message;
          } finally {
            submit.disabled = false;
          }
        };
        card.append(f);
      }
      root.append(card);
    }
  } else if (view === "policy") {
    const current = await api("policy");
    const value = current?.policy ? JSON.parse(current.policy) : null;
    const [members, accounts] = await Promise.all([
      allRows("members"),
      allRows("accounts"),
    ]);
    if (!value)
      root.append(
        node(
          "p",
          "初期設定が未完了です。会員を承認し、申請ルールと開始仕訳の登録者を設定してください。実際の開始残高は証憑を添えて開始仕訳で登録します。",
        ),
      );
    const rules = node("details");
    rules.open = true;
    rules.append(node("summary", "購入申請ルール"));
    root.append(rules);
    policyForm(rules, value, members, accounts, form, api);
    await transferRules(root, { form, api, members, accounts });
  } else if (view === "members") {
    for (const m of await api("members")) {
      const c = node("article");
      c.append(node("p", m.label + "　" + jp(m.role) + "　" + jp(m.status)));
      if (
        m.status === "PENDING" ||
        (m.status === "ACTIVE" && m.role !== "OWNER")
      ) {
        const grant = form(
          c,
          m.status === "PENDING" ? "参加を承認" : "操作権限を変更",
          [
            [
              "operations",
              "許可する操作",
              "multiple",
              Object.entries(me.operations),
            ],
          ],
          (b, k) =>
            api(
              "members/" +
                m.id +
                "/" +
                (m.status === "PENDING" ? "approve" : "role"),
              { ...b, role: "MEMBER", expectedVersion: m.version },
              k,
            ),
        );
        for (const o of grant.elements.operations.options)
          o.selected = JSON.parse(m.grants ?? "[]").includes(o.value);
      }
      if (m.status === "PENDING")
        form(c, "参加を却下", [], (_, k) =>
          api("members/" + m.id + "/reject", { expectedVersion: m.version }, k),
        );
      if (m.status === "ACTIVE" && m.role !== "OWNER") {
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
    const advances = await allRows("advances");
    if (!advances.length) root.append(node("p", "未精算の立替はありません。"));
    for (const d of advances) {
      const c = node("article");
      c.append(
        node("h2", money(d.amount)),
        node(
          "p",
          "立替者 " +
            (d.member === membership.id
              ? "自分"
              : "会員 · " + d.member.slice(0, 8)),
        ),
      );
      if (d.canSettle)
        form(
          c,
          "精算を記帳",
          [["occurredAt", "精算日時", "datetime-local"]],
          (b, k) =>
            api(
              "transactions/" + d.e + "/settle",
              { occurredAt: instantJST(b.occurredAt) },
              k,
            ),
        );
      root.append(c);
    }
  } else if (view === "evidence") {
    await evidence(root, { form, api, allRows, workspace, can });
  } else if (view === "reports") {
    const input = node("input");
    input.type = "month";
    input.value = new Date(Date.now() + 32400000).toISOString().slice(0, 7);
    input.setAttribute("aria-label", "集計する月");
    const output = node("section");
    let renderId = 0;
    async function monthReport() {
      const month = input.value,
        current = ++renderId;
      output.replaceChildren();
      if (!month) return;
      const [totals, lines, movements] = await Promise.all([
        api("reports/totals?month=" + month),
        api("reports/monthly?month=" + month),
        api("reports/movements?month=" + month),
      ]);
      if (renderId !== current) return;
      const t = totals[0];
      output.append(
        node("h2", month + " 月次集計"),
        node(
          "p",
          "収益 " +
            money(t.income) +
            "　費用 " +
            money(t.expense) +
            "　差引 " +
            money(t.net),
        ),
        node("p", "取引日に基づく収益と費用の集計です。"),
      );
      if (movements.length) {
        output.append(node("h3", "会計間の入出金（収益・費用の集計外）"));
        table(
          output,
          ["資金の由来・用途", "相手会計", "入出金額"],
          movements.map((m) => [
            m.note + "による" + (m.direction === "IN" ? "入金" : "出金"),
            m.counterparty,
            money(m.amount),
          ]),
        );
      }
      table(
        output,
        ["科目", "借貸", "金額"],
        lines.map((r) => [
          r.name,
          r.side === "DEBIT" ? "借方" : "貸方",
          money(r.amount),
        ]),
      );
    }
    input.onchange = () =>
      monthReport().catch((e) => (by("message").textContent = e.message));
    await monthReport();
    root.append(
      input,
      button("CSVダウンロード", async () => {
        const month = input.value,
          exportWorkspace = workspace;
        let offset = 0;
        const chunks = [];
        for (;;) {
          const r = await fetch(
            "/api/exports/transactions.csv?month=" +
              month +
              "&limit=100&offset=" +
              offset,
            {
              headers: {
                "X-Workspace-Id": exportWorkspace,
                "X-Group-Entry": sessionStorage.getItem("group-entry"),
              },
            },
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
          month + ".csv",
        );
      }),
      output,
    );
  }
}
function can(operation) {
  return (
    membership.role === "OWNER" || membership.permissions.includes(operation)
  );
}
function allowed(view) {
  if (!membership || membership.status !== "ACTIVE") return false;
  if (membership.role === "OWNER") return true;
  if (["dashboard", "more"].includes(view)) return true;
  const required = {
    purchases: "requests",
    transfers: "transfers",
    incomes: "income",
    transactions: "history",
    reports: "reports",
    evidence: "documents",
    advances: "advances",
  };
  return membership.permissions.includes(required[view]);
}
function navigate(view, focus = null) {
  linkedTransfer = null;
  linkedPurchase = null;
  history.pushState(
    { view, workspace, focus },
    "",
    location.pathname + "?screen=" + encodeURIComponent(view),
  );
  return show(view);
}
window.addEventListener("popstate", () => {
  linkedTransfer = null;
  linkedPurchase = null;
  refresh().catch((e) => (by("message").textContent = e.message));
});
async function show(view) {
  const content = by("content");
  content.setAttribute("aria-busy", "true");
  by("content").firstElementChild?.dispose?.();
  page = view;
  const current = ++generation;
  by("workspace-context").textContent =
    membership.name + " · " + phases[membership.phase];
  by("title").textContent = titles[view];
  by("title").focus();
  by("role").textContent = jp(membership.role);
  by("nav")
    .querySelectorAll("button")
    .forEach((n) =>
      n.setAttribute(
        "aria-current",
        n.dataset.route ===
          (view === "transfers"
            ? "purchases"
            : ["dashboard", "purchases", "transactions"].includes(view)
              ? view
              : "more")
          ? "page"
          : "false",
      ),
    );
  by("message").textContent = "";
  by("content").replaceChildren();
  const root = node("div");
  try {
    if (!allowed(view)) throw Error("この操作の権限がありません。");
    await render(root, view, workspace);
    if (current === generation) by("content").replaceChildren(root);
    else root.dispose?.();
  } catch (e) {
    if (current === generation) by("message").textContent = e.message;
  } finally {
    if (current === generation) content.removeAttribute("aria-busy");
  }
}
let refreshing = 0;
async function refresh() {
  const ticket = ++refreshing;
  ++generation;
  by("content").removeAttribute("aria-busy");
  by("content").firstElementChild?.dispose?.();
  by("content").replaceChildren();
  by("nav").replaceChildren();
  by("workspace-context").textContent = "";
  by("role").textContent = "";
  if (
    !new URL(location.href).searchParams.has("screen") &&
    !history.state?.view
  )
    page = "dashboard";
  const url = new URL(location.href);
  const launch = resolveGroupLaunch(url.searchParams, sessionStorage);
  if (launch !== "ready" || url.searchParams.has("b")) {
    if (launch !== "ready")
      console.info({ event: "group_launch", reason: launch });
    by("title").textContent = "グループから会計を開く";
    by("content").append(
      node(
        "p",
        "LINEグループで「会計」と送り、「会計を開く」を選んでください。",
      ),
    );
    return;
  }
  const response = await api("me");
  if (ticket !== refreshing) return;
  me = response;
  const open = async (w) => {
    sessionStorage.setItem("selected-account", w);
    workspace = w;
    page = "dashboard";
    history.replaceState({ workspace: w, view: page }, "", "?screen=dashboard");
    await refresh();
  };
  workspace =
    history.state?.workspace ||
    sessionStorage.getItem("selected-account") ||
    "";
  membership = me.accounts.find(
    (a) => a.w === workspace && a.status === "ACTIVE",
  );
  const selector = by("workspace");
  selector.hidden = true;
  if (!membership || url.searchParams.has("entry")) {
    by("title").textContent = "グループの会計";
    const root = node("section");
    by("content").replaceChildren(root);
    const target = url.searchParams.get("account");
    const active =
      target &&
      me.accounts.find((a) => a.binding === target && a.status === "ACTIVE");
    if (active) return open(active.w);
    groupEntry(root, me, api, open, refresh, target);
    return;
  }
  membership.permissions = JSON.parse(membership.grants || "[]");
  page = url.searchParams.get("screen") || "dashboard";
  by("nav").append(
    button("会計一覧", () => {
      history.pushState(
        null,
        "",
        "?entry=" + encodeURIComponent(sessionStorage.getItem("group-entry")),
      );
      return refresh();
    }),
  );
  for (const [key, title] of [
    ["dashboard", "ホーム"],
    ["purchases", "申請・承認"],
    ["transactions", "取引履歴"],
    ["more", "その他"],
  ]) {
    if (!allowed(key)) continue;
    const n = button(title, () => navigate(key));
    n.dataset.route = key;
    by("nav").append(n);
  }
  await show(page || "dashboard");
}
async function start() {
  try {
    beginGroupLaunch(new URL(location.href).searchParams, sessionStorage);
    await initLIFF();
    await refresh();
  } catch (e) {
    if (e.status !== 401) {
      by("message").textContent = e.message;
      return;
    }
    if (window.liff?.isLoggedIn()) {
      await api("auth/line", { idToken: window.liff.getIDToken() });
      await refresh();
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
start().catch((e) => {
  by("message").textContent = e.message;
});
