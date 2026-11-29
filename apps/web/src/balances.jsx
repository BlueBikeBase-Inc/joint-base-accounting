import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
const currency = new Intl.NumberFormat("ja-JP", {
  style: "currency",
  currency: "JPY",
});
export function balances(container, accounts) {
  const root = createRoot(container);
  flushSync(() =>
    root.render(
      accounts.length ? (
        accounts.map((a) => (
          <article key={a.id}>
            <h2>{a.name}</h2>
            <div className="money">
              使用可能額 {currency.format(a.available)}
            </div>
            <p>
              帳簿残高 {currency.format(a.book)}　予約{" "}
              {currency.format(a.reserved)}　未精算{" "}
              {currency.format(a.unsettled)}
            </p>
          </article>
        ))
      ) : (
        <p>資金勘定が登録されていません。</p>
      ),
    ),
  );
  return () => root.unmount();
}
