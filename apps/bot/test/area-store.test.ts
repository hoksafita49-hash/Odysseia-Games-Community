import { mkdtemp, readdir, readFile, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loginRules } from "../src/access.js";
import { areaStore } from "../src/area-store.js";

vi.mock("../src/config/authorization.js", () => ({
  authorization: {
    developerId: "401",
    guildId: "101",
    playerRoleIds: ["201"],
    managerRoleIds: [],
  },
}));

const channel = {
  guildId: "101",
  channelId: "502",
  actorId: "401",
  op: "admin",
  channelType: 0,
  roleIds: [],
  proof: { guildId: "101", channelId: "502", actorId: "401", canView: true, ancestorIds: [] },
};
const post = {
  ...channel,
  channelId: "503",
  channelType: 11,
  parentId: "502",
  proof: { ...channel.proof, channelId: "503", ancestorIds: ["502"] },
};
const game = {
  ...post,
  op: "create",
  actorId: "402",
  roleIds: ["201"],
  proof: { ...post.proof, actorId: "402" },
};
const publish = { ...post, op: "publish" };
const forum = { id: "511", type: 15, guild_id: "101", name: "茶话会" };
const topic = { id: "512", type: 11, guild_id: "101", name: "周末棋局", parent_id: forum.id };
let directory: string;
const file = () => join(directory, "901-101.areas.json");
const store = () => areaStore(directory, "901", "101");
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bot-areas-"));
});
afterEach(async () => {
  for (const name of await readdir(directory)) {
    if (name === "901-101.areas.json" || name === "901-101.areas.json.tmp") {
      await unlink(join(directory, name));
    }
  }
  await rmdir(directory);
});

it("重复授权不改旧文件、规则顺序及无关条目", async () => {
  const original = JSON.stringify({
    guildId: "101",
    applicationId: "901",
    allowedIds: ["502", "503"],
    excludedIds: ["510"],
  });
  await writeFile(file(), original);
  const before = await stat(file(), { bigint: true });
  await store().update(post, "allow");
  expect(await readFile(file(), "utf8")).toBe(original);
  expect((await stat(file(), { bigint: true })).mtimeNs).toBe(before.mtimeNs);
});

it("旧文字频道重新授权仅当前生效，子区和相邻论坛的帖子均需单独设置", async () => {
  await writeFile(
    file(),
    JSON.stringify({
      applicationId: "901",
      guildId: "101",
      allowedIds: ["502", "511"],
      excludedIds: ["504"],
    }),
  );
  const text = { ...forum, id: "502", type: 0 };
  expect(await store().manage(channel, "allow", "502", text)).toMatchObject({
    allowed: true,
    changed: true,
  });
  expect(store().allowed("502")).toBe(true);
  expect(store().allowed("503", "502")).toBe(false);
  expect(store().allowed("504", "502")).toBe(false);
  expect(store().allowed("512", "511")).toBe(false);
  expect(await store().manage(channel, "allow", "502", text)).toMatchObject({
    allowed: true,
    changed: false,
  });
});
it("管理入口与目标分离，查阅不落盘，旧论坛授权不下传，明确排除仍下传", async () => {
  const areas = store();
  const act = (op: "read" | "allow" | "exclude" | "remove") =>
    areas.manage(channel, op, topic.id, topic, forum);
  expect(await act("read")).toMatchObject({
    rule: "unset",
    allowed: false,
    source: "default",
    changed: false,
  });
  expect(await act("remove")).toMatchObject({ changed: false });
  expect(await readdir(directory)).toEqual([]);
  await areas.manage(channel, "allow", forum.id, forum);
  expect(await act("read")).toMatchObject({ allowed: false, source: "default" });
  expect(areas.allowed(topic.id, forum.id)).toBe(false);
  await areas.manage(channel, "forum", forum.id, forum);
  expect(areas.allowed(forum.id)).toBe(true);
  expect(await act("read")).toMatchObject({ rule: "unset", source: "default", allowed: false });
  expect(await act("exclude")).toMatchObject({ rule: "exclude", changed: true, allowed: false });
  expect(await act("exclude")).toMatchObject({ changed: false });
  expect(await act("remove")).toMatchObject({
    rule: "unset",
    changed: true,
    source: "default",
    allowed: false,
  });
  expect(await act("allow")).toMatchObject({
    rule: "allow",
    changed: true,
    source: "self",
    allowed: true,
  });
  await areas.manage(channel, "exclude", forum.id, forum);
  expect(await act("read")).toMatchObject({ rule: "allow", source: "parent", allowed: false });
  expect(store().allowed(topic.id, forum.id)).toBe(false);
  expect(await areas.read()).toEqual({ guildId: "101", allowedIds: ["512"], excludedIds: ["511"] });
});

it("无管理资格、跨服、错目标、缺父级或错动作均不能读写指定区域", async () => {
  const areas = store();
  for (const entry of [
    game,
    { ...game, op: "admin" },
    publish,
    { ...channel, guildId: "102" },
    { ...channel, proof: { ...channel.proof, canView: false } },
  ]) {
    await expect(areas.manage(entry, "read", forum.id, forum)).rejects.toThrow();
    await expect(areas.manage(entry, "allow", forum.id, forum)).rejects.toThrow();
  }
  await expect(areas.manage(channel, "allow", "0511", forum)).rejects.toThrow();
  await expect(areas.manage(channel, "allow", "513", topic, forum)).rejects.toThrow();
  await expect(areas.manage(channel, "allow", topic.id, topic)).rejects.toThrow();
  await expect(
    areas.manage(channel, "allow", topic.id, topic, { ...forum, guild_id: "102" }),
  ).rejects.toThrow();
  await expect(
    areas.manage(channel, "allow", forum.id, { ...forum, guild_id: "102" }),
  ).rejects.toThrow();
  await expect(areas.manage(channel, "reset" as "allow", forum.id, forum)).rejects.toThrow();
  expect(await readdir(directory)).toEqual([]);
});

it("空服仅开发者可设区，允许本帖后重启仍可开局，排除及移除只改变当前帖", async () => {
  const first = store();
  const injected = { ...game, areas: { guildId: "101", allowedIds: ["503"], excludedIds: [] } };
  expect(await first.authorize(injected)).toBe(false);
  expect(await first.authorize(publish)).toBe(false);
  expect(await first.authorize(channel)).toBe(true);
  expect(await readdir(directory)).toEqual([]);
  await first.update(channel, "allow");
  expect(await first.authorize(game)).toBe(false);
  expect(await first.authorize(publish)).toBe(false);
  await first.update(post, "allow");
  const second = store();
  expect(await second.authorize(game)).toBe(true);
  expect(await second.authorize(publish)).toBe(true);
  expect(await second.authorize({ ...post, op: "create" })).toBe(false);
  await second.update(post, "exclude");
  expect(await first.authorize(game)).toBe(false);
  expect(await first.authorize(publish)).toBe(false);
  expect(await first.authorize(post)).toBe(true);
  await first.update(post, "remove");
  expect(await second.authorize(game)).toBe(false);
  expect(second.allowed(channel.channelId)).toBe(true);
  await second.update(channel, "remove");
  expect(await first.authorize(game)).toBe(false);
  await first.update(post, "allow");
  await first.update(post, "allow");
  await first.update(channel, "exclude");
  expect(await second.authorize(game)).toBe(false);
  expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({
    applicationId: "901",
    guildId: "101",
    allowedIds: ["503"],
    excludedIds: ["502"],
  });
  expect(await readdir(directory)).toEqual(["901-101.areas.json"]);
  expect(await areaStore(directory, "902", "101").authorize(game)).toBe(false);
});

it("只允许本人在真实当前位置管理，无法改服、冒充管理、修改玩家资格或从发布路径代写", async () => {
  expect(() => areaStore(directory, "901", "102")).toThrow();
  expect(() => areaStore(directory, "../901", "101")).toThrow();
  const areas = store();
  for (const entry of [
    { ...game, op: "admin", roleIds: ["301"] },
    { ...post, guildId: "102" },
    publish,
    { ...post, channelId: "504" },
    { ...post, proof: { ...post.proof, canView: false } },
  ])
    await expect(areas.update(entry, "allow")).rejects.toThrow();
  await expect(areas.update(post, "manager" as "allow")).rejects.toThrow();
  expect(await readdir(directory)).toEqual([]);
  expect(loginRules("101")).toEqual([{ guildId: "101", roleIds: ["201"] }]);
});

it("配置本服管理组后可首设、排除并移除本级记录，撤组后拒绝写入", async () => {
  vi.resetModules();
  vi.doMock("../src/config/authorization.js", () => ({
    authorization: {
      developerId: "401",
      guildId: "101",
      playerRoleIds: ["201"],
      managerRoleIds: ["301", "302"],
    },
  }));
  try {
    const { areaStore } = await import("../src/area-store.js");
    const areas = areaStore(directory, "901", "101");
    const manager = { ...game, op: "admin", roleIds: ["302"] };
    const publish = { ...manager, op: "publish" };
    await areas.update(manager, "allow");
    expect(await areas.authorize(publish)).toBe(true);
    expect(await areas.authorize(game)).toBe(true);
    expect(await areas.authorize({ ...manager, op: "create" })).toBe(false);
    await areas.update(manager, "exclude");
    expect(await areas.authorize(manager)).toBe(true);
    expect(await areas.authorize(publish)).toBe(false);
    expect(await areas.authorize(game)).toBe(false);
    for (const invalid of [
      { ...manager, roleIds: ["201"] },
      { ...manager, guildId: "102" },
      { ...manager, channelId: "504" },
      { ...manager, proof: { ...game.proof, canView: false } },
      publish,
    ])
      await expect(areas.update(invalid, "remove")).rejects.toThrow();
    expect((await areas.read()).excludedIds).toEqual(["503"]);
    await areas.update(manager, "remove");
    expect(await areas.read()).toEqual({ guildId: "101", allowedIds: [], excludedIds: [] });
    expect(await areas.authorize(publish)).toBe(false);
  } finally {
    vi.doUnmock("../src/config/authorization.js");
    vi.resetModules();
  }
});

it("错误归属、额外权限字段、非法或损坏的记录不放行、不覆盖、不改登录投影", async () => {
  const areas = store();
  const row = { applicationId: "901", guildId: "101", allowedIds: ["503"], excludedIds: [] };
  for (const data of [
    "{",
    "null",
    ...[
      { ...row, applicationId: "902" },
      { ...row, guildId: "102" },
      { ...row, developerId: "402" },
      { ...row, allowedIds: ["503", null] },
      { ...row, excludedIds: ["503"] },
    ].map((item) => JSON.stringify(item)),
  ]) {
    await writeFile(file(), data);
    await expect(areas.read()).rejects.toThrow();
    expect(await areas.authorize(game)).toBe(false);
    await expect(areas.update(post, "allow")).rejects.toThrow();
    expect(await readFile(file(), "utf8")).toBe(data);
  }
  expect(loginRules("101")).toEqual([{ guildId: "101", roleIds: ["201"] }]);
});

it("已占用的临时文件阻止并发覆盖，读者只见已提交的旧记录，释放后可更新", async () => {
  const areas = store();
  await areas.update(post, "allow");
  const original = await readFile(file(), "utf8");
  const pending = `${file()}.tmp`;
  await writeFile(pending, "{", { flag: "wx" });
  await expect(store().update(post, "exclude")).rejects.toThrow("区域记录不可用");
  expect(await readFile(pending, "utf8")).toBe("{");
  expect(await readFile(file(), "utf8")).toBe(original);
  expect(await areas.authorize(game)).toBe(true);
  await unlink(pending);
  await areas.update(post, "exclude");
  expect(await store().authorize(game)).toBe(false);
});
