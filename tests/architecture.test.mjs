import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
const packages = fs.readdirSync("packages");
const all = packages.filter((p) => p !== "infrastructure");
const deps = {
  contracts: [],
  "shared-kernel": [],
  workflows: all,
  "group-admin": ["contracts", "shared-kernel", "identity"],
  portal: ["queries", "contracts", "identity", "shared-kernel"],
  infrastructure: ["contracts"],
};
test("公開入口・依存方向・純粋なドメインを検査", () => {
  for (const root of ["apps", "packages"])
    for (const rel of fs.readdirSync(root, { recursive: true })) {
      if (!rel.endsWith(".ts")) continue;
      const file = path.join(root, rel),
        owner = rel.split(path.sep)[0],
        contents = fs.readFileSync(file, "utf8");
      for (const [, specifier] of contents.matchAll(
        /(?:from\s*|import\s*)["']([^"']+)["']/g,
      )) {
        if (root === "packages" && rel.includes("/domain/"))
          assert.doesNotMatch(
            specifier,
            /infrastructure|contracts|cloudflare|http|sqlite|line-sdk/,
          );
        if (!specifier.startsWith(".")) continue;
        const target = path.normalize(path.join(path.dirname(file), specifier));
        const m = target.match(/^packages\/([^/]+)\/(.+)$/);
        if (!m) {
          if (root === "packages") assert.fail(file + " depends on " + target);
          continue;
        }
        if (root === "packages" && owner === m[1]) continue;
        assert.equal(m[2], "src/index.ts", file + " imports private " + target);
        if (root === "packages")
          assert.ok(
            (deps[owner] ?? ["contracts", "shared-kernel"]).includes(m[1]),
            file + " depends on " + m[1],
          );
      }
    }
});
test("BOT12 BOTから会計Commandへの直接・推移依存を拒否", () => {
  const visited = new Set();
  function walk(file) {
    if (visited.has(file)) return;
    visited.add(file);
    const src = fs.readFileSync(file, "utf8");
    if (file.startsWith("apps/line-bot/"))
      assert.doesNotMatch(
        src,
        /\b(?:Store|Database|execute|prepare|stmt|eval|require|import\s*\()\b/,
      );
    const ast = ts.createSourceFile(file, src, ts.ScriptTarget.Latest);
    for (const declaration of ast.statements) {
      if (
        !ts.isImportDeclaration(declaration) &&
        !ts.isExportDeclaration(declaration)
      )
        continue;
      const spec = declaration.moduleSpecifier?.text;
      if (!spec) continue;
      if (!spec.startsWith(".")) {
        assert.fail("unexpected adapter dependency " + spec);
      }
      const dep = path.normalize(path.join(path.dirname(file), spec));
      assert.doesNotMatch(
        dep,
        /packages\/(?:workflows|accounting|procurement|treasury|group-admin|infrastructure)\/|apps\/(?:api|jobs)\//,
      );
      walk(dep);
    }
  }
  walk("apps/line-bot/src/index.ts");
});
