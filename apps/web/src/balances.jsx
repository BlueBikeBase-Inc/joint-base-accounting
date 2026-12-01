import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { yen, jp } from "./labels.ts";
export function balances(
  container,
  accounts,
  pending,
  month,
  recent,
  navigate,
) {
  const root = createRoot(container);
  flushSync(() =>
    root.render(
      <div className="home-grid">
        <section className="funds" tabIndex="0" aria-label="資金勘定の残高">
          {accounts.length ? (
            accounts.map((a) => (
              <article
                className={
                  "fund " +
                  (/現金/.test(a.name)
                    ? "cash"
                    : /銀行|預金/.test(a.name)
                      ? "bank"
                      : "other")
                }
                key={a.id}
              >
                <span>
                  {/現金/.test(a.name)
                    ? "▣ "
                    : /銀行|預金/.test(a.name)
                      ? "▤ "
                      : "◇ "}
                  　{a.name}
                </span>
                <h2>現在使えるお金</h2>
                <strong className="money">{yen(a.available)}</strong>
                <dl>
                  {[
                    ["帳簿残高", a.book],
                    ["予約額", a.reserved],
                    ["未精算額", a.unsettled],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{yen(v)}</dd>
                    </div>
                  ))}
                </dl>
              </article>
            ))
          ) : (
            <p>資金勘定がありません。</p>
          )}
        </section>
        <section className="actions">
          {[
            ["incomes", "＋", "お金が入った"],
            ["purchases", "↗", "購入を申請"],
            ["transfers", "⇆", "資金移動"],
            ["advances", "⇄", "立替精算"],
            ["transactions", "≡", "取引を見る"],
          ].map(([key, icon, label]) => (
            <button key={key} onClick={() => navigate(key)}>
              <span aria-hidden="true">{icon}</span>
              {label}
            </button>
          ))}
        </section>
        <button className="pending" onClick={() => navigate("purchases")}>
          購入の承認待ち <b>{pending.count}件</b>　›
        </button>
        <button className="pending" onClick={() => navigate("transfers")}>
          資金移動の承認待ち <b>{pending.transfers}件</b>　›
        </button>
        <article>
          <h2>今月の収益・費用</h2>
          <dl>
            {[
              ["収益", month.income],
              ["費用", month.expense],
              ["差引", month.net],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{yen(v)}</dd>
              </div>
            ))}
          </dl>
        </article>
        <article>
          <h2>最近の取引</h2>
          {recent.length ? (
            recent.map((r, i) => (
              <div className="tx" key={i}>
                <small>{r.day}</small>
                <span>{r.direction || jp(r.source)}</span>
                <b
                  className={
                    r.source === "PURCHASE"
                      ? "expense"
                      : r.source === "TRANSFER"
                        ? "transfer"
                        : ""
                  }
                >
                  {r.source === "PURCHASE"
                    ? "−"
                    : r.source === "INCOME"
                      ? "+"
                      : ""}
                  {yen(r.amount)}
                </b>
              </div>
            ))
          ) : (
            <p>取引はまだありません。</p>
          )}
        </article>
      </div>,
    ),
  );
  return () => root.unmount();
}
