import { node, money, jst, button, table, save } from "./ui.js";
import { jp, instantJST } from "./labels.ts";
export async function evidence(root, { form, api, allRows, workspace, can }) {
  const view = "evidence";
  function area(title) {
    const d = node("details");
    d.append(node("summary", title));
    root.append(d);
    return d;
  }
  const originals = area("原本と保存済みの証憑");
  if (can("upload"))
    form(originals, "原本を保存", [["file", "原本", "file"]], async (b, k) => {
      if (!b.file) throw Error("ファイルを選択してください。");
      await api("evidence", b.file, k, true);
    });
  const [files, entries, accounts] = await Promise.all([
    allRows("evidence"),
    can("history") ? allRows("transactions") : [],
    can("accounts") ? allRows("accounts") : [],
  ]);
  const fileLabel = (f) =>
    jst(f.created) + " · " + f.mime + " · " + f.size + " B";
  const funds = accounts
    .filter((a) => a.kind === "FUND")
    .map((a) => [a.id, a.name]);
  for (const f of files) {
    const c = node("article");
    c.append(
      node("p", fileLabel(f) + "　" + jp(f.verification)),
      button("原本をダウンロード", async () => {
        const r = await fetch("/api/evidence/" + f.id, {
          headers: {
            "X-Workspace-Id": workspace,
            "X-Group-Entry": sessionStorage.getItem("group-entry"),
          },
        });
        if (!r.ok) throw Error("原本を取得できません。");
        save(await r.blob(), f.id);
      }),
    );
    originals.append(c);
  }
  form(
    area("CSVから明細を取り込む"),
    "CSV明細取込",
    [
      ["file", "共通書式のCSV", "file"],
      ["source", "取得元"],
      ["externalAccountId", "外部口座ID"],
    ],
    async (b, k) => {
      if (!b.file) throw Error("CSVを選択してください。");
      const file = await api("evidence", b.file, k + "-file", true);
      await api(
        "imports",
        {
          source: b.source,
          externalAccountId: b.externalAccountId,
          evidenceId: file.id,
          csv: await b.file.text(),
        },
        k,
      );
    },
  );
  const items = await allRows("statements");
  const matching = area("取引と明細を照合");
  table(
    matching,
    ["日時", "取引先", "金額"],
    items.map((i) => [jst(i.occurred), i.merchant, money(i.amount)]),
  );
  form(
    matching,
    "入出金と仕訳の照合",
    [
      [
        "statementId",
        "対象明細",
        "",
        items.map((i) => [
          i.id,
          jst(i.occurred) + " " + i.merchant + " " + money(i.amount),
        ]),
      ],
      [
        "entryId",
        "対象仕訳",
        "",
        entries.map((e) => [
          e.id,
          jst(e.occurred) +
            " " +
            (e.description || jp(e.source)) +
            " " +
            money(e.amount),
        ]),
      ],
      ["fundAccountId", "資金勘定", "", funds],
      ["matchedAmount", "割当額", "number"],
      ["basis", "照合根拠"],
    ],
    (b, k) => api("matches", b, k),
  );
  form(
    area("帳簿と実残高を比較"),
    "実残高の照合",
    [
      ["accountId", "資金勘定", "", funds],
      ["asOf", "照合時点", "datetime-local"],
      ["actualBalance", "実残高（円）"],
      ["evidenceId", "根拠の証憑", "", files.map((f) => [f.id, fileLabel(f)])],
      ["reason", "確認内容"],
    ],
    (b, k) =>
      api(
        "reconciliations",
        {
          ...b,
          actualBalance: Number(b.actualBalance),
          asOf: instantJST(b.asOf),
        },
        k,
      ),
  );
}
