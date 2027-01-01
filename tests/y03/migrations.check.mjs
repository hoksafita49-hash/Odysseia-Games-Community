import assert from "node:assert/strict";
import { test } from "node:test";
import { checkout, fresh, plan, priorScripts, verifyPriorSql } from "./migrations.mjs";

for (const version of ["005", "006"]) {
  test(`版本 ${version} 严格匹配目录、首迁、重跑与旧库增量`, async () => {
    const p = plan(version);
    assert.equal(p.files.length, Number(version));
    assert.deepEqual([...p.prior, ...p.change], p.files);
    assert.equal(p.change.length, 1);
    const scripts = priorScripts(version);
    assert.deepEqual(
      scripts.map((s) => s.name),
      p.prior,
    );
    assert.equal(
      scripts.at(-1).name,
      version === "005" ? "004_upstream_revocation.sql" : "005_private_rooms.sql",
    );
    for (const script of scripts) {
      const { name, sql } = script;
      assert.deepEqual(verifyPriorSql(name, sql.replaceAll("\n", "\r\n")), script);
      assert.throws(() => verifyPriorSql(name, `${sql}\n`), /摘要不匹配/);
      assert.throws(
        () => verifyPriorSql(name, scripts.find((s) => s.name !== name).sql),
        /摘要不匹配/,
      );
    }
    const check = (list, again = [], rows = p.files) => {
      let calls = 0;
      return fresh(
        { query: async () => ({ rows: rows.map((name) => ({ name })) }) },
        async () => (calls++ ? again : list),
        p,
      );
    };
    await check(p.files);
    for (const bad of [
      p.prior,
      [...p.files, "007_unknown.sql"],
      [...p.files, p.files.at(-1)],
      p.files.toReversed(),
    ]) {
      await assert.rejects(check(bad));
      await assert.rejects(check(p.files, [], bad));
    }
    await assert.rejects(check(p.files, p.change));
  });
}
test("拒绝未知目标及与包不符的显式目标", () => {
  assert.throws(() => plan("007"));
  assert.throws(() => priorScripts("007"));
  assert.throws(() => verifyPriorSql("007_unknown.sql", "SELECT 1"), /未知历史迁移/);
  assert.throws(() => checkout(checkout().version === "005" ? "006" : "005"));
});
