import { node, button, money, jst } from "./ui.js";
import { jp, instantJST, localJST } from "./labels.ts";
export async function calendar(root, { api, form, allRows, navigate, focus }) {
  const today = localJST().slice(0, 10);
  let day = focus?.day || today,
    month = day.slice(0, 7),
    offset = 0,
    ticket = 0;
  const filters = node("details"),
    controls = node("div"),
    grid = node("div"),
    list = node("section"),
    heading = node("h2");
  filters.append(node("summary", "絞り込み"));
  grid.className = "calendar";
  controls.className = "month-nav";
  const inputs = {};
  for (const [key, label, opts] of [
    [
      "kind",
      "取引種別",
      [
        "INCOME",
        "INTERACCOUNT",
        "PURCHASE",
        "TRANSFER",
        "SETTLEMENT",
        "OPENING",
        "REVERSAL",
      ].map((x) => [x, jp(x)]),
    ],
    [
      "account",
      "勘定",
      (await allRows("history/accounts")).map((x) => [x.id, x.name]),
    ],
    ["from", "開始日"],
    ["to", "終了日"],
  ]) {
    const l = node("label", label),
      i = node(opts ? "select" : "input");
    if (opts) {
      i.add(new Option("すべて", ""));
      for (const [k, v] of opts) i.add(new Option(v, k));
    } else i.type = "date";
    inputs[key] = i;
    l.append(i);
    filters.append(l);
  }
  const redraw = () =>
    draw().catch((e) => list.replaceChildren(node("p", e.message)));
  filters.onchange = () => {
    focus = null;
    offset = 0;
    redraw();
  };
  function select(value) {
    focus = null;
    day = value;
    month = day.slice(0, 7);
    offset = 0;
    return draw();
  }
  function move(delta) {
    const d = new Date(month + "-01T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + delta);
    return select(d.toISOString().slice(0, 10));
  }
  controls.append(
    button("前月", () => move(-1)),
    button("当月", () => select(today)),
    button("翌月", () => move(1)),
  );
  root.append(heading, controls, filters, grid, list);
  async function draw() {
    const seq = ++ticket,
      params = new URLSearchParams(
        Object.entries(inputs).map(([k, v]) => [k, v.value]),
      );
    const [counts, entries] = await Promise.all([
      api("history/calendar?month=" + month + "&" + params),
      api(
        "history/day?day=" +
          day +
          "&limit=20&offset=" +
          offset +
          (focus?.entry ? "&entry=" + encodeURIComponent(focus.entry) : "") +
          "&" +
          params,
      ),
    ]);
    if (seq !== ticket) return;
    heading.textContent = month.replace("-", "年") + "月";
    grid.replaceChildren();
    list.replaceChildren(node("h2", day + " の取引"));
    const total = counts.find((r) => r.day === day);
    const totals = node("div");
    totals.className = "daily-totals";
    for (const [key, label] of [
      ["sales", "売上（収益の内訳）"],
      ["income", "収益"],
      ["expense", "費用"],
      ["net", "差引"],
    ])
      totals.append(node("span", label + " " + money(total?.[key] ?? 0)));
    list.append(totals);
    for (const s of "月火水木金土日") grid.append(node("span", s));
    const start = new Date(month + "-01T00:00:00Z");
    for (let n = 0; n < (start.getUTCDay() + 6) % 7; n++)
      grid.append(node("span"));
    for (
      let n = 1;
      n <=
      new Date(
        Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
      ).getUTCDate();
      n++
    ) {
      const date = month + "-" + String(n).padStart(2, "0"),
        count = counts.find((r) => r.day === date)?.count ?? 0,
        b = button(String(n), () => select(date));
      b.setAttribute("aria-label", date + " " + count + "件");
      b.setAttribute("aria-pressed", String(date === day));
      if (count) {
        const net = counts.find((r) => r.day === date).net;
        b.append(
          node("small", count + "件"),
          node("small", (net > 0 ? "+" : "") + net.toLocaleString("ja-JP")),
        );
      }
      grid.append(b);
    }
    if (!entries.length) list.append(node("p", "該当する取引はありません。"));
    for (const e of entries) {
      const c = node("article"),
        d = node("details");
      c.append(
        node("h3", e.description || jp(e.source)),
        node(
          "p",
          jst(e.occurred) + "　" + jp(e.source) + "　" + money(e.amount),
        ),
        node("p", e.accounts),
      );
      d.append(node("summary", "取引詳細"), node("small", "仕訳番号 " + e.id));
      d.open = focus?.entry === e.id;
      if (e.source === "TRANSFER" || e.source === "PURCHASE")
        d.append(
          button("関連申請を見る", () =>
            navigate(e.source === "TRANSFER" ? "transfers" : "purchases", {
              id: e.ref,
            }),
          ),
        );
      if (e.correction || e.reversal)
        d.append(node("p", "関連する訂正仕訳 " + (e.correction || e.reversal)));
      for (const f of (e.files || "").split(",").filter(Boolean))
        d.append(
          button("証憑を見る", async () => {
            const blob = await api(
              "evidence/" + encodeURIComponent(f),
              undefined,
              undefined,
              true,
            );
            const url = URL.createObjectURL(blob);
            const a = node("a");
            a.href = url;
            a.download = "証憑";
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }),
        );
      if (e.canReverse)
        form(
          d,
          "この取引を訂正",
          [
            ["occurredAt", "訂正日時（日本時間）", "datetime-local"],
            ["reason", "訂正理由"],
          ],
          (b, k) =>
            api(
              "transactions/" + encodeURIComponent(e.id) + "/reverse",
              { ...b, occurredAt: instantJST(b.occurredAt) },
              k,
            ),
        );
      c.append(d);
      list.append(c);
    }
    if (focus?.entry) {
      list.append(button("当日の全取引", () => select(day)));
      return;
    }
    if (offset)
      list.append(
        button("前の20件", () => {
          offset -= 20;
          return draw();
        }),
      );
    if (
      offset + entries.length <
      (counts.find((r) => r.day === day)?.count ?? 0)
    )
      list.append(
        button("次の20件", () => {
          offset += 20;
          return draw();
        }),
      );
  }
  await draw();
}
