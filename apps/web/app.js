import { groupEntry, viewer } from "./src/group-entry.js";
import { initLIFF } from "./src/session.js";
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
import { botPreview } from "./src/bot-preview.js";
import { calendar } from "./src/calendar.js";
import {
  platformPage,
  modeLabel,
  codeButton,
  linkPanel,
} from "./src/workspaces.js";
let linkedPurchase = null,
  linkedTransfer = null;
let workspace = "",
  membership,
  me,
  page = "",
  generation = 0;
const titles = {
  platform: "サービス運営",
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
function joinForm(root) {
  form(
    root,
    "招待から参加申請",
    [
      ["w", "招待された拠点ID"],
      ["invite", "招待コード"],
    ],
    async (b, k) => {
      await createClient(() => b.w)("members/join", { invite: b.invite }, k);
      workspace = b.w;
      history.replaceState(null, "", location.pathname);
    },
  );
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
  container.append(f);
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
        history.replaceState(null, "", location.pathname);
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
  if (view === "platform") {
    if (
      membership?.enabled &&
      membership?.status === "ACTIVE" &&
      membership?.role !== "VIEWER"
    )
      root.append(
        button("現在の拠点へ戻る", () => {
          history.replaceState(null, "", location.pathname);
          return refresh();
        }),
      );
    await platformPage(root, api, form);
  } else if (view === "dashboard") {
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
    const invites = node("details");
    invites.append(node("summary", "別の拠点への参加"));
    joinForm(invites);
    root.append(invites);
    for (const [category, items] of [
      ["会計・帳簿", ["incomes", "reports", "advances"]],
      ["証憑・照合", ["evidence"]],
      ["組織管理", ["members", "policy"]],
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
    root.append(button("資金移動の申請・承認", () => navigate("transfers")));
    await purchases(root, {
      form,
      api,
      allRows,
      membership,
      linkedPurchase: linkedPurchase || history.state?.focus?.id,
    });
  } else if (view === "transfers") {
    await transferScreen(root, {
      form,
      api,
      allRows,
      membership,
      linked: linkedTransfer || history.state?.focus?.id,
      navigate,
    });
  } else if (view === "incomes") {
    const accounts = await allRows("accounts"),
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
    await linkPanel(root, api, membership, () => show(view));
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
        node(
          "h2",
          row.name || "グループ名を取得できません（…" + row.g.slice(-8) + "）",
        ),
        node(
          "p",
          row.ended_at
            ? "解除済み"
            : row.departed
              ? "BOT退出・配信停止"
              : "連携中",
        ),
      );
      const ids = node("details");
      ids.append(node("summary", "グループID"), node("code", row.g));
      card.append(ids);
      if (!row.ended_at) {
        if (!row.departed)
          card.append(
            button("グループ名を更新", async () => {
              await api(view + "/" + row.id + "/name", {}, crypto.randomUUID());
              if (card.isConnected) await show(view);
            }),
          );
        card.append(
          node("p", "公開内容は未登録者を含むグループ全員に表示されます。"),
          node(
            "p",
            "公開プレビュー　" +
              (JSON.parse(row.scopes).map(jp).join("・") ||
                "概要は非公開。会計画面へのリンクを表示します。"),
          ),
        );
        botPreview(card, api, JSON.parse(row.scopes));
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
          const scopes = selected(scope),
            topics = selected(events);
          try {
            if (
              !(await confirmAction("公開・通知設定", [
                "グループ全員に公開：" + (scopes.map(jp).join("、") || "なし"),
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
    const bound = (await api("line-groups")).some((g) => !g.ended_at);
    if (bound)
      root.append(
        node(
          "p",
          "参加者にはLINEグループの会計メニューから、この会計への参加を申請してもらってください。",
        ),
      );
    else codeButton(root, api, "INVITE", workspace);
    for (const m of await api("members")) {
      const c = node("article");
      c.append(node("p", m.label + "　" + jp(m.role) + "　" + jp(m.status)));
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
    await evidence(root, { form, api, allRows, workspace });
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
      const [totals, lines] = await Promise.all([
        api("summary/monthly?month=" + month),
        api("reports/monthly?month=" + month),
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
            { headers: { "X-Workspace-Id": exportWorkspace } },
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
const admins = ["line-groups", "policy", "members", "audit-logs"];
function allowed(view) {
  if (view === "platform") return me?.platformAdmin === true;
  return (
    membership?.enabled &&
    membership.status === "ACTIVE" &&
    membership.role !== "VIEWER" &&
    (!admins.includes(view) || membership.role === "OWNER")
  );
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
    view === "platform"
      ? "サービス全体"
      : membership
        ? membership.name + " · " + modeLabel(membership.mode)
        : "";
  by("title").textContent = titles[view];
  by("title").focus();
  by("role").textContent =
    view === "platform" ? "サービス運営者" : jp(membership?.role);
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
  const response = await api("me");
  if (ticket !== refreshing) return;
  me = response;
  const locationURL = new URL(location.href);
  if (locationURL.searchParams.has("entry")) {
    by("title").textContent = "グループの会計案内";
    by("workspace").hidden = true;
    by("platform").hidden = true;
    const section = node("section");
    by("content").replaceChildren(section);
    await groupEntry(section, api, locationURL, (w, view) => {
      workspace = w;
      page = view;
      history.replaceState({ workspace: w, view }, "", "?screen=" + view);
      return refresh();
    });
    return;
  }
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
      if (ticket !== refreshing) return;
      linkedTransfer = target === "transfers" ? route.transferId : null;
      linkedPurchase = target === "purchases" ? route.purchaseId : null;
      workspace = route.workspace;
    }
    if (
      !binding &&
      history.state?.workspace &&
      me.memberships.some((m) => m.w === history.state.workspace)
    )
      workspace = history.state.workspace;
    page = target;
    if (binding)
      history.replaceState(
        {
          view: target,
          workspace,
          binding,
          notice: locationURL.searchParams.get("notice"),
        },
        "",
        location.href,
      );
  }
  by("platform").hidden = !me.platformAdmin;
  by("platform").onclick = () => navigate("platform");
  const selector = by("workspace");
  selector.replaceChildren();
  for (const m of me.memberships) {
    const option = node(
      "option",
      m.name + " · " + modeLabel(m.mode) + (m.enabled ? "" : " · 停止中"),
    );
    option.value = m.w;
    selector.append(option);
  }
  if (!me.memberships.some((m) => m.w === workspace))
    workspace = me.memberships[0]?.w ?? "";
  selector.value = workspace;
  selector.hidden = !workspace;
  selector.onchange = () => {
    if (
      by("content").querySelector("form[data-dirty]") &&
      !window.confirm("未保存の入力を破棄して拠点を切り替えますか？")
    ) {
      selector.value = workspace;
      return;
    }
    linkedTransfer = null;
    linkedPurchase = null;
    workspace = selector.value;
    page = "";
    history.replaceState(null, "", location.pathname);
    refresh().catch((e) => (by("message").textContent = e.message));
  };
  membership = me.memberships.find((m) => m.w === workspace);
  by("workspace-context").textContent = membership
    ? membership.name + " · " + modeLabel(membership.mode)
    : "";
  by("nav").replaceChildren();
  by("content").replaceChildren();
  if (page === "platform" && me.platformAdmin) {
    await show("platform");
    return;
  }
  if (membership && !membership.enabled) {
    by("title").textContent = "利用停止中";
    return;
  }
  if (membership?.status !== "ACTIVE") {
    by("title").textContent = "拠点参加";
    if (membership)
      by("content").append(node("p", "会員状態　" + jp(membership.status)));
    if (!membership) {
      by("content").append(
        node(
          "p",
          "LINEグループで会計メニューを開き、参加する会計を選んでください。",
        ),
      );
      const legacy = node("details");
      legacy.append(node("summary", "未連携拠点の個別招待を利用"));
      joinForm(legacy);
      by("content").append(legacy);
    } else
      by("content").append(node("p", "オーナーに申請状況をご確認ください。"));
    return;
  }
  if (membership.role === "VIEWER") {
    by("title").textContent = "閲覧会員";
    const section = node("section");
    by("content").append(section);
    await viewer(
      section,
      createClient(() => membership.w),
    );
    if (ticket !== refreshing) return;
    const invite = button("別の拠点の招待を利用", () => {
      invite.remove();
      joinForm(by("content"));
    });
    by("content").append(invite);
    return;
  }
  for (const [key, title] of [
    ["dashboard", "ホーム"],
    ["purchases", "申請・承認"],
    ["transactions", "取引履歴"],
    ["more", "その他"],
  ]) {
    const n = button(title, () => navigate(key));
    n.dataset.route = key;
    by("nav").append(n);
  }
  await show(page || "dashboard");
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
