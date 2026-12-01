import { handle as handler } from "../apps/api/src/index.ts";
export const testEnv = {
  LINE_CHANNEL_ID: "line",
  LINE_SAME_PROVIDER_LOGIN_CHANNEL: "line",
  LINE_ACCESS_TOKEN: "mock",
  LINE_CHANNEL_SECRET: "secret",
  LINE_BOT_DESTINATION: "bot",
  LINE_LIFF_URL: "https://miniapp.line.me/test",
};
export function bindForHTTP(f) {
  for (const w of ["north", "south"]) {
    f.raw
      .prepare(
        "INSERT OR IGNORE INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES(?,?,?,'ann',1)",
      )
      .run("binding-" + w, "G-" + w, w);
    f.raw
      .prepare("INSERT OR IGNORE INTO line_group_policies(binding) VALUES(?)")
      .run("binding-" + w);
    f.raw
      .prepare("UPDATE group_entries SET entry=? WHERE g=?")
      .run("entry-" + w, "G-" + w);
  }
}
export function stubLine(url) {
  const p = new URL(url).pathname.split("/");
  if (p[5] === "member")
    return Promise.resolve(Response.json({ userId: decodeURIComponent(p[6]) }));
  if (p[5] === "summary")
    return Promise.resolve(
      Response.json({ groupId: p[4], groupName: "共同作業グループ" }),
    );
  throw Error("unexpected external request");
}
export async function handle(req, env, db) {
  if (!req.headers.has("X-Group-Entry"))
    req.headers.set("X-Group-Entry", "entry-north");
  return handler(req, { ...testEnv, ...env }, db);
}
