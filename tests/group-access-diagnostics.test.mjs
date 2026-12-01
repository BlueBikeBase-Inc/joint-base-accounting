import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./v07-support.mjs";
import {
  beginGroupLaunch,
  resolveGroupLaunch,
} from "../apps/web/src/session.js";

test("新規LIFF起動は前回の入口を破棄し、SDKが復元した新しい入口だけを使う", () => {
  const map = new Map([
    ["group-entry", "old"],
    ["selected-account", "old-account"],
  ]);
  const storage = {
    setItem: (k, v) => map.set(k, v),
    getItem: (k) => map.get(k) ?? null,
    removeItem: (k) => map.delete(k),
  };
  const params = (s) => new URLSearchParams(s);
  beginGroupLaunch(params("liff.state=opaque"), storage);
  assert.equal(
    resolveGroupLaunch(params("liff.state=opaque&entry=wrong"), storage),
    "redirect_pending",
  );
  assert.ok(!map.has("group-entry"));
  assert.equal(
    resolveGroupLaunch(params(""), storage),
    "liff_entry_not_restored",
  );
  assert.equal(resolveGroupLaunch(params("entry=new"), storage), "ready");
  assert.equal(map.get("group-entry"), "new");
  assert.equal(
    resolveGroupLaunch(params("screen=dashboard"), storage),
    "ready",
  );
  assert.equal(
    resolveGroupLaunch(params("entry=&entry=another"), storage),
    "liff_entry_invalid",
  );
  assert.equal(resolveGroupLaunch(params(""), storage), "entry_missing");
});

test("GET /meの拒否理由と外部HTTPステータスを安全な診断項目のみで記録する", async (t) => {
  const f = await setup(t),
    logs = [],
    original = globalThis.fetch;
  t.mock.method(console, "warn", (record) => logs.push(record));
  async function denied(reason, entry = f.entry, status, details) {
    const n = logs.length;
    const r = await f.api("me", null, "aa", "", entry);
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, "PERMISSION_DENIED");
    assert.deepEqual(logs.slice(n), [
      {
        event: "group_access",
        reason,
        requestId: r.data.error.requestId,
        httpStatus: status,
        ...details,
      },
    ]);
    assert.deepEqual(r.data.error.details, {});
  }
  await denied("entry_missing", "");
  f.env.LINE_SAME_PROVIDER_LOGIN_CHANNEL = "different";
  await denied("channel_mismatch");
  delete f.env.LINE_SAME_PROVIDER_LOGIN_CHANNEL;
  await denied("channel_config_missing");
  f.env.LINE_SAME_PROVIDER_LOGIN_CHANNEL = "line";
  const token = f.env.LINE_ACCESS_TOKEN;
  f.env.LINE_ACCESS_TOKEN = "";
  await denied("messaging_token_missing");
  f.env.LINE_ACCESS_TOKEN = token;
  await denied("db_entry_unknown", "unknown-private-value");
  f.raw.exec("UPDATE users SET provider='other' WHERE id='ann'");
  await denied("db_user_channel_unmatched");
  f.raw.exec("UPDATE users SET provider='line' WHERE id='ann'");
  for (const status of [400, 401, 403, 404, 429, 500, 503]) {
    globalThis.fetch = async () =>
      new Response("sensitive upstream body", { status });
    await denied("line_http_error", f.entry, status);
  }
  globalThis.fetch = async () => {
    throw Error("private network details");
  };
  await denied("line_network_error", f.entry, undefined, {
    phase: "fetch",
    exceptionType: "Error",
    causeCode: "unclassified",
  });
  globalThis.fetch = async () => {
    throw new TypeError("private token and URL", {
      cause: { code: "ECONNRESET", message: "private cause" },
    });
  };
  await denied("line_network_error", f.entry, undefined, {
    phase: "fetch",
    exceptionType: "TypeError",
    causeCode: "ECONNRESET",
  });
  globalThis.fetch = async () => {
    throw new TypeError(
      "Invalid redirect value, must be one of ... private details",
    );
  };
  await denied("line_network_error", f.entry, undefined, {
    phase: "fetch",
    exceptionType: "TypeError",
    causeCode: "unsupported_redirect_mode",
  });
  globalThis.fetch = async () => new Response("{");
  await denied("line_profile_invalid", f.entry, 200, {
    phase: "response_body",
    exceptionType: "SyntaxError",
    causeCode: "unclassified",
  });
  globalThis.fetch = async () => Response.json({ displayName: "private" });
  await denied("line_profile_invalid", f.entry, 200);
  globalThis.fetch = async () =>
    Response.json({ userId: "private-other-person" });
  await denied("line_user_mismatch", f.entry, 200);
  globalThis.fetch = original;
  assert.equal((await f.api("me")).status, 200);
  await f.hook("leave");
  await denied("db_group_departed");
});
