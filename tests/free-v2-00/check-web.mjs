import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { inputFor, isolatedSite } from "../free-v2-03/rooms.mjs";
import { forGame } from "./four-table.mjs";
import { clientSize, orientationChecks } from "./orientation.mjs";
import { freeEntry, withFreeWeb } from "./web.mjs";

const html = await readFile(new URL("../../apps/web/index.html", import.meta.url), "utf8");
for (const game of ["x1", "d1", "m1", "m2"]) {
  test(`${game} 仅挂载约定免费房，沿用正式页面`, () => {
    const { handler } = freeEntry(game).transformIndexHtml;
    const out = handler(html);
    assert.equal(out.split("/src/launch-main.ts").length, 2);
    assert(out.includes(`mountFreeClub("${game}")`));
    assert(!out.includes("/src/main.ts"));
    assert(out.includes('name="referrer" content="no-referrer"'));
    assert.throws(() => handler(out));
    assert.throws(() => handler(html + html));
  });
}
test("分款挂载不能替代共用大厅的实际构建入口", () => {
  assert.throws(() => freeEntry("four"));
});

test("同服测试逐桌绑定合成身份，拒绝错房、串席和重复日志", () => {
  const plans = ["x1", "m1"].map((game) => ({
    game,
    count: 2,
    identities: [{ id: `${game}0` }, { id: `${game}1` }],
  }));
  const logs = new Map();
  const host = {
    plans,
    logs,
    accounts: new Map([
      ["x10", { accountId: "a" }],
      ["x11", { accountId: "b" }],
    ]),
    issue: (...args) => args,
  };
  assert.throws(() => forGame(host, "d1"));
  const table = forGame(host, "x1");
  assert.deepEqual(table.issue(1, "test"), ["x1", 1, "test"]);
  assert.throws(() => table.changes);
  const row = {
    record: { id: "one" },
    event: { game: "x1", gameId: "A" },
    members: [
      { id: "a", seat: 0 },
      { id: "b", seat: 1 },
    ],
  };
  logs.set("other", [{ event: { game: "m1" } }]);
  logs.set("one", [row]);
  assert.deepEqual(table.changes, [row]);
  const unchanged = table.checkpoint();
  const rematch = table.beginRematch();
  const next = (owner, gameId) => ({
    ...row,
    event: { ...row.event, kind: "again", gameId },
    receipts: [{ owner }],
  });
  const room = logs.get("one");
  room.push(next("a", "A"));
  assert.throws(rematch);
  room.push(next("b", "B"));
  rematch();
  for (const invalid of [
    next("b", "A"),
    next("a", "B"),
    { ...next("b", "B"), record: { id: "wrong" } },
    { ...next("b", "B"), members: [] },
  ]) {
    room[2] = invalid;
    assert.throws(rematch);
  }
  room.length = 1;
  logs.get("one").push({ ...row, event: { ...row.event, kind: "presence" } });
  unchanged();
  row.members[1].seat = 0;
  assert.throws(unchanged);
  row.members[1].seat = 1;
  logs.get("one").push({ ...row, event: { ...row.event, kind: "act" } });
  assert.throws(unchanged);
  logs.set("two", [row]);
  assert.throws(() => table.changes);
});

test("错误玩法不得进入构建和启动", async () => {
  let called = false;
  for (const game of ["y", "l", undefined, "m1?seat=1", 'x1">', ["d1"]]) {
    await assert.rejects(
      withFreeWeb(game, () => {
        called = true;
      }),
      /只接受首发免费房/,
    );
  }
  assert(!called);
});

test("手机主方向分玩法，电脑保持宽屏", () => {
  for (const game of ["x1", "d1", "m1", "m2"]) {
    for (const index of [0, 1, 2, 3]) {
      const { width, height, mobile } = clientSize(game, index);
      assert.equal(mobile, index % 2 === 1);
      assert.equal(width < height, mobile && game === "x1");
    }
  }
});

test("触屏电脑的触点数不改变上下文操作方式，关闭或串页均拒绝", () => {
  const pages = [10, 1, 0, 1].map((maxTouchPoints) => ({
    maxTouchPoints,
    isClosed: () => false,
  }));
  const ctx = { pages, ...orientationChecks(pages, { plan: { game: "m1" } }) };
  const { isTouchPage } = ctx;
  const touch = inputFor(ctx);
  assert.deepEqual(pages.map(touch), [false, true, false, true]);
  assert.throws(() => inputFor({ ...ctx, isTouchPage: () => 1 }));
  assert.throws(() => touch({ ...pages[1] }));
  assert.deepEqual(pages.map(isTouchPage), [false, true, false, true]);
  assert.throws(() => isTouchPage({ ...pages[1] }), /不属于本批/);
  pages[1].isClosed = () => true;
  assert.throws(() => touch(pages[1]));
  assert.throws(() => isTouchPage(pages[1]), /不属于本批/);
});

test("切换两次不误写，只计本人动作并拒绝串页、换席及意外出牌", async () => {
  const record = {
    record: { id: "room" },
    event: { kind: "act", gameId: "one" },
    receipts: [{ owner: "b" }],
    members: [{ id: "a", seat: 0 }],
  };
  const table = {
    accounts: new Map([["first", { accountId: "a" }]]),
    plan: { identities: [{ id: "first" }] },
    changes: [record],
  };
  let size = { width: 844, height: 390 };
  let onChange = () => {};
  const page = {
    isClosed: () => false,
    viewportSize: () => size,
    setViewportSize(next) {
      size = next;
      onChange();
    },
    waitForFunction(_check, wide) {
      assert.equal(size.width > size.height, wide);
    },
  };
  const { isIsolatedPage, rotate, countActs } = orientationChecks([page], table);
  assert(!isIsolatedPage({ ...page }));
  await assert.rejects(rotate({ ...page }), /不属于本批/);
  await rotate(page);
  await rotate(page);
  assert.equal(size.width, 844);
  assert.equal(countActs(page), 0);
  onChange = () => {
    record.members[0].seat++;
  };
  await assert.rejects(rotate(page), /换席/);
  onChange = () => {
    table.changes.push({ ...record, receipts: [{ owner: "a" }] });
  };
  await assert.rejects(rotate(page), /意外操作/);
  assert.equal(countActs(page), 1);
});

test("逻辑站点只接受本批所有独立上下文，其他页面不得访问保留端口", () => {
  const pages = [0, 1].map((i) => ({
    isClosed: () => false,
    context: () => i,
    url: () => "http://127.0.0.1:5173/",
  }));
  const { isIsolatedPage } = orientationChecks(pages, {});
  const ctx = { pages, site: "http://127.0.0.1:5173", isIsolatedPage };
  assert.equal(isolatedSite(ctx, 2).origin, ctx.site);
  assert.throws(() => isolatedSite({ ...ctx, isIsolatedPage: undefined }, 2));
  assert.throws(() => isolatedSite({ ...ctx, pages: [pages[0], { ...pages[1] }] }, 2));
  assert.throws(() => isolatedSite({ ...ctx, site: "http://127.0.0.1:3000" }, 2));
  assert.throws(() => isolatedSite({ ...ctx, site: "http://localhost:5173" }, 2));
});
