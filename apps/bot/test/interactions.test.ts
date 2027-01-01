import { expect, it } from "vitest";
import {
  createRouter,
  deferPrivate,
  failure,
  type OfflineInteraction,
  panel,
  readConfig,
} from "../src/index.js";

const config = readConfig({
  NODE_ENV: "test",
  DISCORD_CLIENT_ID: "100",
  BOT_GUILD_ID: "101",
  BOT_CHANNEL_ID: "102",
  BOT_PANEL_MESSAGE_ID: "103",
  APP_ORIGIN: "https://game.example.com",
});
const event = {
  id: "201",
  application_id: "100",
  guild_id: "101",
  channel_id: "102",
  member: { user: { id: "301" } },
  type: 3,
  message: { id: "103" },
  data: { component_type: 2, custom_id: "album:1:coins" },
} satisfies OfflineInteraction;
const privateOnly = { type: 4, data: { flags: 64, allowed_mentions: { parse: [] } } };

it("慢查询先私密确认，超时与限流不回退到公开频道", () => {
  expect(deferPrivate()).toEqual({ type: 5, data: { flags: 64 } });
  expect(failure(config, "AUTH_UNAVAILABLE")).toMatchObject(privateOnly);
  expect(failure(config, "RATE_LIMITED")).toMatchObject(privateOnly);
});

it.each(["album", "compact"] as const)("%s 每项操作均能分发，链接不进入路由", (layout) => {
  const route = createRouter(config, layout);
  const results = new Set<string>();
  for (const row of panel(config, layout).components) {
    for (const item of row.components) {
      if ("url" in item) continue;
      const controls =
        item.type === 3
          ? item.options.map((option) => ({ label: option.label, values: [option.value] }))
          : [{ label: item.label }];
      for (const control of controls) {
        const reply = route({
          ...event,
          id: String(400 + results.size),
          data: {
            custom_id: item.custom_id,
            component_type: item.type,
            ...("values" in control ? { values: control.values } : {}),
          },
        });
        expect(reply).toMatchObject(privateOnly);
        expect(reply).toMatchObject({ data: { content: expect.stringContaining(control.label) } });
        results.add(control.label);
      }
    }
  }
  expect(results).toEqual(
    new Set(["快速匹配", "返回对局", "创建房间", "加入房间", "邀请好友", "我的资料", "我的金币"]),
  );
});

it("同一交互不二次应答，连续点击分用户和动作，冷却后可重试", () => {
  const route = createRouter(config);
  const first = route(event, 0);
  expect(first).toMatchObject(privateOnly);
  expect(route(event, 1)).toEqual({ kind: "duplicate" });
  expect(route({ ...event, id: "202" }, 2)).toMatchObject({
    data: { flags: 64, content: expect.stringContaining("上一次回复") },
  });
  expect(route({ ...event, id: "203", member: { user: { id: "302" } } }, 3)).toEqual(first);
  expect(
    route({ ...event, id: "204", data: { ...event.data, custom_id: "album:1:profile" } }, 4),
  ).toMatchObject({ data: { content: expect.stringContaining("我的资料") } });
  expect(route({ ...event, id: "205" }, 1500)).toEqual(first);
  expect(route(event, 1501)).toEqual({ kind: "duplicate" });
});

it("去重表满时停止受理，过期后释放容量", () => {
  const route = createRouter(config);
  for (let i = 1; i <= 4096; i++) route({ ...event, id: String(i) }, 0);
  const next = { ...event, id: "4097" };
  expect(route(next, 1)).toEqual(failure(config, "RATE_LIMITED"));
  expect(route({ ...event, id: "4098", member: { user: { id: "302" } } }, 900000)).toEqual(
    createRouter(config)(event),
  );
  // 限流回复晚 1 毫秒，不能随首批容量释放一起失去去重保护。
  expect(route(next, 900000)).toEqual({ kind: "duplicate" });
  expect(route(next, 900001)).toEqual(createRouter(config)(event));
});

it("错误应用、无效操作者忽略，错误服务器、频道及私信不执行", () => {
  for (const invalid of [
    { application_id: "104" },
    { member: { user: { id: "0" } } },
    { id: "" },
  ]) {
    expect(createRouter(config)({ ...event, ...invalid })).toEqual({ kind: "ignore" });
  }
  const { guild_id: _guild, ...dm } = event;
  for (const invalid of [dm, { ...event, guild_id: "104" }, { ...event, channel_id: "105" }]) {
    expect(createRouter(config)(invalid)).toMatchObject({
      data: { flags: 64, content: "请在指定游戏频道使用面板。" },
    });
  }
});

it("旧消息、旧版本、错菜单、伪造选项和多选统一失效", () => {
  const menu = { component_type: 3, custom_id: "album:1:menu" };
  const expired = createRouter(config)({ ...event, message: { id: "999" } });
  expect(expired).toMatchObject({
    data: { flags: 64, content: expect.stringContaining("已失效") },
  });
  for (const data of [
    { ...event.data, custom_id: "album:0:coins" },
    { ...event.data, values: ["coins"] },
    { ...event.data, component_type: 3 },
    { ...menu, values: ["coins"] },
    { ...menu, values: ["admin"] },
    { ...menu, values: ["create", "join"] },
    { ...menu, values: [] },
  ])
    expect(createRouter(config)({ ...event, data })).toEqual(expired);
  expect(createRouter(config, "compact")(event)).toEqual(expired);
});

it("自报角色和目标不能切换本人、查询他人或打开管理功能", () => {
  const injected = {
    ...event,
    roles: ["admin"],
    target: "其他玩家",
    balance: "999999",
    displayName: "@everyone",
  };
  expect(createRouter(config)(injected)).toEqual(createRouter(config)(event));
  for (const name of ["游戏管理", "游戏配置", "游戏管理 金币增加"]) {
    const response = createRouter(config)({ ...injected, type: 2, data: { name } });
    expect(response).toMatchObject(privateOnly);
    expect(JSON.stringify(response)).not.toMatch(/其他玩家|999999|@everyone|custom_id|admin/);
    if (name === "游戏管理")
      expect(response).toMatchObject({ data: { content: expect.stringContaining("尚未开放") } });
  }
});

it("无访问证明只接收统一错误码，唯一去向为干净大厅", () => {
  const denied = failure(config, "ROOM_UNAVAILABLE");
  expect(denied).toMatchObject(privateOnly);
  expect(denied.data.content).toBe("邀请不可用或无权加入\n请联系邀请人确认访问资格并索取新链接。");
  expect(denied.data.components).toEqual([
    {
      type: 1,
      components: [{ type: 2, style: 5, label: "返回大厅", url: "https://game.example.com/" }],
    },
  ]);
  for (const code of [
    "INTERNAL",
    "UNAUTHORIZED",
    "ROLE_REQUIRED",
    "BANNED",
    "AUTH_UNAVAILABLE",
    "RATE_LIMITED",
    "SESSION_EXPIRED",
  ] as const) {
    expect(failure(config, code)).toMatchObject(privateOnly);
  }
});

it("满载限流同样只应答一次，拒绝记录耗尽也不驱逐已受理事件", () => {
  const route = createRouter(config);
  const send = (id: number) => route({ ...event, id: String(id) }, 0);
  for (let id = 1; id <= 4096; id++) send(id);
  expect(send(4097)).toEqual(failure(config, "RATE_LIMITED"));
  expect(send(4097)).toEqual({ kind: "duplicate" });
  for (let id = 4098; id <= 8192; id++) send(id);
  expect(send(8193)).toEqual({ kind: "ignore" });
  for (const id of [1, 4097, 8192]) expect(send(id)).toEqual({ kind: "duplicate" });
});

it("回执丢失、拒绝后改参重投都不产生第二次应答", () => {
  const route = createRouter(config);
  const invalid = { ...event, message: { id: "999" } };
  const second = { ...event, id: "202" };
  expect(route(invalid, 0)).toMatchObject({
    data: { flags: 64, content: expect.stringContaining("已失效") },
  });
  expect(route(event, 1)).toEqual({ kind: "duplicate" });
  // 丢弃首次应答，模拟投递结果未知。越过点击冷却仍不能再次应答。
  expect(route(second, 2)).toMatchObject({
    data: { flags: 64, content: expect.stringContaining("我的金币") },
  });
  expect(route(second, 1502)).toEqual({ kind: "duplicate" });
  expect(route({ ...second, type: 2, data: { name: "游戏管理" } }, 1503)).toEqual({
    kind: "duplicate",
  });
});
