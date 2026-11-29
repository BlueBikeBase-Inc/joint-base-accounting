import {
  positive,
  requireThat,
  yen,
} from "../../../shared-kernel/src/index.ts";
export interface Line {
  account: string;
  side: "DEBIT" | "CREDIT";
  amount: number;
}
export function validate(lines: Line[]) {
  requireThat(lines.length >= 2);
  let debit = 0,
    credit = 0;
  for (const l of lines) {
    positive(l.amount);
    if (l.side === "DEBIT") debit = yen(debit + l.amount);
    else {
      requireThat(l.side === "CREDIT");
      credit = yen(credit + l.amount);
    }
  }
  requireThat(debit === credit);
}
export function pair(debit: string, credit: string, amount: number): Line[] {
  return [
    { account: debit, side: "DEBIT", amount },
    { account: credit, side: "CREDIT", amount },
  ];
}
