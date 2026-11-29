// Generates SQL for operator review. Never connects to a database.
import { readFileSync } from "node:fs";
const [file] = process.argv.slice(2);
if (!file)
  throw Error(
    "Usage: node scripts/bootstrap.mjs deployment.json > reviewed-bootstrap.sql",
  );
const b = JSON.parse(readFileSync(file, "utf8"));
const q = (s) => {
  if (typeof s !== "string" || !s.trim() || s.includes("\0"))
    throw Error("Invalid deployment field");
  return "'" + s.replaceAll("'", "''") + "'";
};
const w = q(b.workspaceId);
if (!Array.isArray(b.accounts) || !b.accounts.length)
  throw Error("accounts required");
console.log("INSERT INTO workspaces VALUES(" + w + "," + q(b.name) + ",NULL);");
console.log(
  "INSERT INTO members VALUES(" +
    w +
    "," +
    q(b.ownerMemberId) +
    ",(SELECT id FROM users WHERE provider=" +
    q(b.lineChannelId) +
    " AND subject=" +
    q(b.verifiedSubject) +
    "),'OWNER','ACTIVE',1);",
);
for (const a of b.accounts) {
  if (!["FUND", "INCOME", "EXPENSE", "PAYABLE", "EQUITY"].includes(a.kind))
    throw Error("Invalid account kind");
  console.log(
    "INSERT INTO accounts VALUES(" +
      [w, q(a.id), q(a.name), q(a.kind), "1"].join(",") +
      ");",
  );
}
