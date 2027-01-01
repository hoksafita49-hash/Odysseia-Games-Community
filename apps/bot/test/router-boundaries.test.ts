import { expect, it } from "vitest";
import { createRouter, type OfflineInteraction, readConfig } from "../src/index.js";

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

const duplicate = { kind: "duplicate" };

it("切换版式后，新实例首次收到原按钮仅生成私密失效提示，各实例独立去重", () => {
  const album = createRouter(config, "album");
  const first = album(event, 0);
  expect(first).toMatchObject({
    type: 4,
    data: { flags: 64, content: expect.stringContaining("我的金币") },
  });
  expect(album(event, 1)).toEqual(duplicate);

  // 原事件不改 ID、消息绑定或按钮。这里仅断言返回值，不模拟 Discord 投递。
  const compact = createRouter(config, "compact");
  expect(compact(event, 2)).toEqual({
    type: 4,
    data: {
      flags: 64,
      allowed_mentions: { parse: [] },
      content: "此面板已失效，请回到指定游戏频道，使用最新面板。",
      components: [],
    },
  });
  expect(compact(event, 3)).toEqual(duplicate);
  expect(album(event, 4)).toEqual(duplicate);

  // 失效源于控件不匹配。相同版式的新实例也没有原记录，但可以识别该按钮。
  expect(createRouter(config, "album")(event, 5)).toEqual(first);
});

it("时钟回拨后，先写入且未到期的记录会阻挡后写入记录的清理", () => {
  const a = event;
  const b = { ...event, id: "202", member: { user: { id: "302" } } };
  const normal = createRouter(config);
  const rolledBack = createRouter(config);

  // 使用不同操作者，排除同一动作的点击冷却。两组只有写入顺序不同。
  const firstB = normal(b, 0);
  const firstA = normal(a, 1000);
  for (const reply of [firstB, firstA]) {
    expect(reply).toMatchObject({
      type: 4,
      data: { flags: 64, content: expect.stringContaining("我的金币") },
    });
  }
  expect(rolledBack(a, 1000)).toEqual(firstA);
  expect(rolledBack(b, 0)).toEqual(firstB);

  // B 的到期时间为 900000，A 为 901000。顺序正常时 B 可按时重用。
  expect(normal(b, 900000)).toEqual(firstB);
  expect(normal(a, 900000)).toEqual(duplicate);

  // 现行清理遇到 A 就停止。以下记录当前边界，不要求将来保留回拨导致的延迟。
  expect(rolledBack(b, 900000)).toEqual(duplicate);
  expect(rolledBack(b, 900999)).toEqual(duplicate);
  expect(rolledBack(b, 901000)).toEqual(firstB);
  expect(rolledBack(a, 901000)).toEqual(firstA);
});
