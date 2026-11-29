import { requireThat } from "../../shared-kernel/src/index.ts";
// Explicit interchange format. Provider-specific exports need a separately tested mapping.
export function parseCSV(source: string) {
  const text = source.replace(/^\uFEFF/, "");
  requireThat(text.length <= 262144);
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += c;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      closed = false;
      continue;
    }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      closed = false;
      continue;
    }
    requireThat(!closed);
    if (c === '"') {
      requireThat(field === "");
      quoted = true;
    } else field += c;
  }
  requireThat(!quoted);
  if (row.length || field || closed) {
    row.push(field);
    rows.push(row);
  }
  requireThat(
    JSON.stringify(rows.shift()) ===
      JSON.stringify([
        "externalId",
        "occurredAt",
        "amount",
        "currency",
        "merchant",
      ]),
  );
  return rows.map((fields) => {
    requireThat(fields.length === 5 && /^-?\d+$/.test(fields[2]));
    const [externalId, occurredAt, amount, currency, merchant] = fields;
    return {
      externalId,
      occurredAt,
      amount: Number(amount),
      currency,
      merchant,
    };
  });
}
