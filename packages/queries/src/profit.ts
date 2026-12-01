// Apply the same earning/expense convention to posted ledger lines at either reporting grain.
export const incomeLine =
  "CASE WHEN a.kind='INCOME' THEN CASE l.side WHEN 'CREDIT' THEN l.amount ELSE -l.amount END ELSE 0 END";
export const expenseLine =
  "CASE WHEN a.kind='EXPENSE' THEN CASE l.side WHEN 'DEBIT' THEN l.amount ELSE -l.amount END ELSE 0 END";
