import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import * as bot from "@odysseia/bot";
import { failure } from "@odysseia/core/server";

// 仅在已构建 Bot 的组合副本显式运行。调用公开入口，不读取进程凭据。
const env = {
  NODE_ENV: "test",
  APP_ORIGIN: "http://127.0.0.1:5173",
  DISCORD_CLIENT_ID: "101",
  BOT_GUILD_ID: "102",
  BOT_CHANNEL_ID: "103",
  BOT_PANEL_MESSAGE_ID: "104",
};
const config = bot.readConfig(env);
const home = `${env.APP_ORIGIN}/`;
const action = {
  id: "211",
  application_id: "101",
  guild_id: "102",
  channel_id: "103",
  member: { user: { id: "9007199254740993" } },
  type: 3,
  message: { id: "104" },
};

test("离线入口拒绝缺配置、外部来源及混入的凭据", () => {
  for (const field of ["DISCORD_CLIENT_ID", "BOT_GUILD_ID", "BOT_CHANNEL_ID", "APP_ORIGIN"]) {
    assert.throws(() => bot.readConfig({ ...env, [field]: "" }));
  }
  for (const patch of [
    { NODE_ENV: "production" },
    { DISCORD_BOT_TOKEN: "标记" },
    { APP_ORIGIN: `${home}?state=example` },
  ]) {
    assert.throws(() => bot.readConfig({ ...env, ...patch }));
  }
});

for (const layout of ["album", "compact"]) {
  test(`${layout} · 同一消息更新，遍历实际组件和菜单，私密应答及去重`, () => {
    const plan = bot.createPanelPlanner(config);
    const router = bot.createRouter(config, layout);
    const update = plan(layout);
    assert.equal(update.kind, "edit");
    assert.equal(update.messageId, config.panelId);
    assert.deepEqual(update.body.allowed_mentions, { parse: [] });
    const labels = [];
    let serial = 300;
    for (const item of update.body.components.flatMap((row) => row.components)) {
      if ("url" in item) {
        assert.equal(item.url, home);
        assert.ok(!("custom_id" in item));
        labels.push(item.label);
        continue;
      }
      for (const entry of item.options ?? [item]) {
        const event = {
          ...action,
          id: String(serial++),
          data: {
            component_type: item.type,
            custom_id: item.custom_id,
            ...(item.options ? { values: [entry.value] } : {}),
          },
        };
        labels.push(entry.label);
        const reply = router(event, 100);
        assert.equal(reply.data.flags, 64);
        assert.ok(reply.data.content.includes(entry.label));
        assert.ok(!JSON.stringify(reply).includes(action.member.user.id));
        assert.deepEqual(router(event, 101), { kind: "duplicate" });
        assert.match(router({ ...event, id: String(serial++) }, 102).data.content, /刚刚已受理/);
        const wrong = router({ ...event, id: String(serial++), channel_id: "999" }, 103);
        assert.equal(wrong.data.flags, 64);
        assert.match(wrong.data.content, /指定游戏频道/);
      }
    }
    assert.deepEqual(
      labels.sort(),
      [
        "进入大厅",
        "快速匹配",
        "返回对局",
        "创建房间",
        "加入房间",
        "邀请好友",
        "我的资料",
        "我的金币",
      ].sort(),
    );
    assert.deepEqual(plan(layout), update);
    assert.equal(plan(layout, "forbidden").kind, "stop");
    assert.equal(plan(layout).kind, "stop");
  });
}

test("邀请卡只携带定位，统一拒绝只给本人和返回大厅操作", () => {
  const locator = randomBytes(24).toString("base64url");
  const card = bot.inviteCard(config, locator);
  const urls = card.components.flatMap((row) => row.components.map((button) => button.url));
  assert.deepEqual(urls, [`${home}invite#locator=${locator}`, home]);
  assert.ok(!JSON.stringify(card.embeds).includes(locator));
  for (const invalid of ["", `${locator}?code=example`, "a".repeat(129)]) {
    assert.throws(() => bot.inviteCard(config, invalid));
  }
  const denied = failure("ROOM_UNAVAILABLE", "qa");
  const response = bot.failure(config, denied.error.code);
  assert.equal(response.data.flags, 64);
  assert.equal(
    response.data.content,
    `${denied.error.message}\n请联系邀请人确认访问资格并索取新链接。`,
  );
  assert.deepEqual(
    response.data.components.flatMap((row) => row.components.map((b) => [b.label, b.url])),
    [["返回大厅", home]],
  );
  assert.deepEqual(bot.deferPrivate(), { type: 5, data: { flags: 64 } });
  const manage = bot.createRouter(config)({ ...action, type: 2, data: { name: "游戏管理" } });
  assert.equal(manage.data.flags, 64);
  assert.match(manage.data.content, /尚未开放/);
});
