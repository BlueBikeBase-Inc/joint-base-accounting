// Offline SQL generator for a trusted operator. Never contacts D1 or prints session tokens.
import { readFileSync } from "node:fs";
const file = process.argv[2];
if (!file)
  throw Error("Usage: node scripts/platform-admin.mjs protected-identity.json");
const input = JSON.parse(readFileSync(file, "utf8"));
function literal(s) {
  if (typeof s !== "string" || !s.trim() || s.includes("\0"))
    throw Error("Missing verified identity");
  return "'" + s.replaceAll("'", "''") + "'";
}
const predicate =
  "id=" +
  literal(input.userId) +
  " AND provider=" +
  literal(input.lineChannelId) +
  " AND subject=" +
  literal(input.verifiedSubject);
console.log(
  "INSERT INTO platform_admins(user) VALUES((SELECT id FROM users WHERE " +
    predicate +
    ")) ON CONFLICT(user) DO NOTHING;",
);
