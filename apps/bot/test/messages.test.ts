import { describe, expect, it, vi } from "vitest";
import { createPanelPlanner, failure, inviteCard, panel, readConfig } from "../src/index.js";

const env = {
  NODE_ENV: "test",
  DISCORD_CLIENT_ID: "9007199254740993",
  BOT_GUILD_ID: "9007199254740994",
  BOT_CHANNEL_ID: "9007199254740995",
  APP_ORIGIN: "http://127.0.0.1:5173",
};
const config = readConfig(env);

describe("离线配置", () => {
  it("保持长 ID 精度，忽略无关字段，配置不含凭据或权限", () => {
    expect(readConfig({ ...env, roles: "admin", balance: "9999" })).toEqual({
      applicationId: env.DISCORD_CLIENT_ID,
      guildId: env.BOT_GUILD_ID,
      channelId: env.BOT_CHANNEL_ID,
      origin: env.APP_ORIGIN,
    });
  });

  it.each(Object.keys(env))("缺失 %s 即拒绝", (key) => {
    expect(() => readConfig({ ...env, [key]: undefined })).toThrow();
  });

  it.each(["", "-1", "01", "0", "1.5", "1 ", "18446744073709551616"])("拒绝异常 ID %s", (id) => {
    expect(() => readConfig({ ...env, BOT_PANEL_MESSAGE_ID: id })).toThrow();
    expect(() => readConfig({ ...env, BOT_GUILD_ID: id })).toThrow();
  });

  it("不接入生产和凭据，异常不回显配置值", () => {
    for (const key of [
      "DISCORD_BOT_TOKEN",
      "BOT_TOKEN",
      "DISCORD_CLIENT_SECRET",
      "SESSION_SECRET",
    ]) {
      expect(() => readConfig({ ...env, [key]: "仅测试标记" })).toThrow(/^离线样例禁止载入凭据。$/);
    }
    expect(() => readConfig({ ...env, NODE_ENV: "production" })).toThrow();
  });

  it.each([
    "https://game.example.com.evil.test",
    "http://127.0.0.1:5173" + "@evil.test",
    "https://game.example.com/?next=foo",
    "https://game.example.com/#ref=foo",
    "https://game.example.com/invite",
    "javascript:void(0)",
    "//evil.test",
  ])("拒绝非批准来源 %s", (origin) => {
    expect(() => readConfig({ ...env, APP_ORIGIN: origin })).toThrow(/APP_ORIGIN/);
  });
});

describe("公开投影与原消息更新", () => {
  it("运行时替换来源也不能生成外链", () => {
    const tampered = { ...config, origin: "https://evil.test" };
    expect(() => panel(tampered)).toThrow(/APP_ORIGIN/);
    expect(() => inviteCard(tampered, "offline_sample_locator_01")).toThrow(/APP_ORIGIN/);
  });
  it("只显式初始化一次，绑定后重复刷新始终编辑同一条消息", () => {
    const planUnbound = createPanelPlanner(config);
    expect(planUnbound().kind).toBe("stop");
    expect(planUnbound("album", "initialize").kind).toBe("create");
    expect(planUnbound("album", "initialize").kind).toBe("stop");
    const bound = readConfig({ ...env, BOT_PANEL_MESSAGE_ID: "1234" });

    for (const layout of ["album", "compact"] as const) {
      const planBound = createPanelPlanner(bound);
      const plan = planBound(layout);
      expect(plan).toMatchObject({
        kind: "edit",
        guildId: config.guildId,
        channelId: config.channelId,
        messageId: "1234",
      });
      expect(planBound(layout, "initialize")).toEqual(plan);
      expect(planBound(layout, "missing").kind).toBe("stop");
      expect(planBound(layout).kind).toBe("stop");
      expect(createPanelPlanner(bound)(layout, "forbidden").kind).toBe("stop");
    }
  });

  it("两种面板统一使用游戏大厅，邀请卡单独标明用途", () => {
    expect(panel(config).embeds[0]?.title).toBe("游戏大厅");
    expect(panel(config, "compact").embeds[0]?.title).toBe("游戏大厅");
    expect(inviteCard(config, "offline_sample_locator_01").embeds[0]?.title).toBe("房间邀请");
  });

  it("两种排版与邀请卡均符合使用的 Discord 组件子集", () => {
    for (const message of [
      panel(config),
      panel(config, "compact"),
      inviteCard(config, "offline_sample_locator_01"),
    ]) {
      expect(message.allowed_mentions.parse).toEqual([]);
      expect(message.components.length).toBeLessThanOrEqual(5);
      expect(JSON.stringify(message)).not.toMatch(
        /游戏管理|冻结|余额|房号|房主|@everyone|玩家名|暗牌/,
      );
      const ids = new Set<string>();
      for (const row of message.components) {
        expect(row.type).toBe(1);
        expect(row.components.length).toBeGreaterThan(0);
        expect(row.components.length).toBeLessThanOrEqual(5);
        for (const item of row.components) {
          if ("url" in item) {
            expect(item.style).toBe(5);
            expect(item).not.toHaveProperty("custom_id");
            expect(new URL(item.url).origin).toBe(config.origin);
            continue;
          }
          expect(item.custom_id.length).toBeLessThanOrEqual(100);
          expect(ids.has(item.custom_id)).toBe(false);
          ids.add(item.custom_id);
          expect(item).not.toHaveProperty("url");
          if (item.type === 3) {
            expect(row.components).toHaveLength(1);
            expect(item.options.length).toBeLessThanOrEqual(25);
            expect(item.max_values).toBe(1);
          }
        }
      }
    }
  });

  it("邀请卡在打开前说明可能直接入席和手动准备，不承诺只查看或披露房间模式", () => {
    const { embeds } = inviteCard(config, "offline_sample_locator_01");
    expect(embeds[0]?.description).toContain("网页核验通过且有空位时，你可能直接入席。");
    expect(embeds[0]?.description).toContain("入席后不会自动准备，请自行点击「准备」。");
    expect(JSON.stringify(embeds)).not.toMatch(
      /不会占座|自行决定是否加入|免费|金币|金额|档位|私房|私人房/,
    );
  });

  it("邀请不附带身份、口令或回调，回大厅不继承定位", () => {
    for (const length of [22, 128])
      expect(() => inviteCard(config, "_".repeat(length))).not.toThrow();
    const card = inviteCard(config, "offline_sample_locator_01");
    expect(card.components[0]?.components).toEqual([
      {
        type: 2,
        style: 5,
        label: "接受邀请",
        url: `${config.origin}/invite#locator=offline_sample_locator_01`,
      },
      { type: 2, style: 5, label: "进入大厅", url: `${config.origin}/` },
    ]);
    for (const value of [
      "",
      "1234",
      "https://evil.test/redirect",
      "x".repeat(21),
      "x".repeat(129),
      `${"x".repeat(22)}&token=test`,
    ]) {
      expect(() => inviteCard(config, value)).toThrow(/^邀请定位格式无效。$/);
    }
  });
});

it("邀请与大厅目标独立，上游不可用和失效拒绝不泄露或重放定位", () => {
  const locator = `${"aB-_".repeat(10)}Xy0`;
  const card = inviteCard(config, locator);
  const start = card.components[0]?.components[0];
  const home = new URL("/", config.origin).href;
  const unavailable = failure(config, "AUTH_UNAVAILABLE");
  expect(unavailable.data).toEqual({
    flags: 64,
    allowed_mentions: { parse: [] },
    content: "暂时无法核验，请稍后再试。",
    components: [],
  });
  for (const code of ["UNAUTHORIZED", "SESSION_EXPIRED", "ROOM_UNAVAILABLE"] as const) {
    const reply = failure(config, code);
    expect(reply.data.flags).toBe(64);
    expect(reply.data.components).toEqual([
      { type: 1, components: [{ type: 2, style: 5, label: "返回大厅", url: home }] },
    ]);
    expect(JSON.stringify(reply).includes(locator)).toBe(false);
  }
  expect(start).toMatchObject({ label: "接受邀请", url: `${home}invite#locator=${locator}` });
  expect(card.components[0]?.components[1]).toMatchObject({ label: "进入大厅", url: home });
});

it("预览输出保留中文操作与私密标记，省略定位、绑定及身份", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await import("../src/preview.js");
    expect(log).toHaveBeenCalledTimes(1);
    const output = String(log.mock.calls[0]?.[0]);
    expect(/locator|guildId|channelId|messageId|userId|\d{17,20}/i.test(output)).toBe(false);
    const sample = JSON.parse(output);
    for (const plan of [sample.album, sample.compact]) {
      expect(plan.kind).toBe("edit");
      expect(plan.body.embeds[0].title).toBe("游戏大厅");
    }
    expect(sample.invitation.embeds[0].title).toBe("房间邀请");
    expect(sample.invitation.components[0].components).toEqual([
      { type: 2, style: 5, label: "接受邀请" },
      { type: 2, style: 5, label: "进入大厅" },
    ]);
    expect(sample.personal.data.flags).toBe(64);
  } finally {
    log.mockRestore();
  }
});

it("创建回执未知时切换布局也不重发，可信绑定恢复后只重试原消息编辑", () => {
  const init = createPanelPlanner(config);
  expect(init("album", "initialize").kind).toBe("create");
  expect(init("compact").kind).toBe("stop");
  expect(init("compact", "initialize").kind).toBe("stop");
  const bound = readConfig({ ...env, BOT_PANEL_MESSAGE_ID: "1234" });
  for (const reason of ["missing", "forbidden"] as const) {
    const edit = createPanelPlanner(bound);
    const attempt = edit("album");
    expect(attempt).toMatchObject({ kind: "edit", messageId: "1234" });
    expect(edit("album")).toEqual(attempt);
    expect(edit("compact", reason).kind).toBe("stop");
    expect(edit("album", "initialize").kind).toBe("stop");
    const messageId = reason === "missing" ? "5678" : "1234";
    const restored = createPanelPlanner(readConfig({ ...env, BOT_PANEL_MESSAGE_ID: messageId }));
    expect(restored("compact")).toMatchObject({
      kind: "edit",
      messageId,
      body: panel(config, "compact"),
    });
    expect(edit().kind).toBe("stop");
  }
});
