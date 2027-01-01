// NODE_ENV=test node tests/web-club/lab.mjs x1。每轮一套隔离服务，六款使用相同的网页入口。
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { backToGame, button, capture, fits, login, press, turn } from "./client.mjs";

const games = {
  x1: ["中国象棋", ".x-grid", ".xv-player.current time"],
  d1: ["斗地主", ".d-controls", ".dv-seat .v-seat.current .v-clock"],
  m1: ["大众麻将", ".mj-dial", ".mj-dial time"],
  m2: ["四川麻将", ".mj-dial", ".mj-dial time"],
  fuse: ["炸弹猫", ".fw-deck", ".fw-hints time"],
  fog: ["骗子酒馆", ".fh-clock", ".fh-clock time"],
};
const team = (client) => client.page.locator(".club-team");
const dock = (client) => client.page.locator(".og-dock");
const footer = (client, name) => press(client, button(dock(client), name));
const open = async (client, loc) => {
  if ((await loc.getAttribute("open")) === null) await press(client, loc.locator("summary"));
};

async function lobby(client) {
  const { page, name } = client;
  await page.locator(".og-lobby").waitFor();
  await expect(page.locator(".og-person bdi")).toHaveText(name);
  await expect(page.locator(".og-head h1")).toBeVisible();
  await expect(page.locator(".og-dock .og-primary,.og-filters select")).toBeEnabled();
  await expect(
    page.locator(".chairs,.club-team,.club.playing,.club-watch,.og-return,.og-message[role=alert]"),
  ).toHaveCount(0);
  await expect(page.locator(".og-main")).toHaveAttribute("aria-busy", "false");
  await fits(page);
}

async function region(client, area) {
  const { page } = client;
  await page.locator(".club-area-list button,.og-lobby").first().waitFor();
  if (await page.locator(".club-area-list").count()) {
    await expect(page.locator(".club-area-list button")).toHaveCount(2);
    await press(client, page.locator(".club-area-list button").filter({ hasText: area }));
  } else if ((await page.locator(".og-region strong").textContent()) !== area) {
    const select = page.getByLabel("选择区服和区域");
    const label = await select.locator("option").filter({ hasText: area }).textContent();
    await select.selectOption({ label: label.trim() });
  }
  await expect(page.locator(".og-region strong")).toHaveText(area);
  await lobby(client);
}

async function choose(client, title) {
  await lobby(client);
  const { page } = client;
  if (await page.locator(".og-filters").count()) {
    await press(
      client,
      page.locator(".og-bar nav button:first-child:visible,.og-head button.og-mobile:visible"),
    );
  }
  const cards = page.locator(".og-grid .og-card");
  await expect(cards).toHaveCount(6);
  const card = cards.filter({ hasText: title });
  await press(client, card);
  await expect(card).toHaveAttribute("aria-pressed", "true");
  await expect(dock(client)).toHaveAttribute("aria-label", `${title}操作`);
}

async function waiting(client, title, mode, count) {
  const { page, name } = client;
  const room = page.locator("main.waiting");
  await room.getByRole("heading", { name: title, exact: true }).waitFor();
  await expect(room.locator(".chairs li strong")).toHaveCount(count);
  const mine = room.locator(".chairs li").filter({ hasText: "（我）" });
  await expect(mine.locator("bdi")).toHaveText(name);
  await expect(mine.locator("small")).toContainText("未准备");
  await expect(team(client).locator(".team-state")).toContainText(mode);
  await expect(room.locator(".invite-copy,input.club-field,[role=alert]")).toHaveCount(0);
  await expect(button(room, "准备")).toBeEnabled();
  await fits(page);
}

async function leave(client) {
  const { page } = client;
  await press(client, button(page.locator(".club-bar"), "离开"));
  const dialog = page.getByRole("dialog", { name: "离开房间", exact: true });
  await press(client, button(dialog, "确认离开"));
  await lobby(client);
}

async function friends(host, phone, observer, title, regionName) {
  await footer(host, "和好友玩");
  await waiting(host, title, "好友桌", 1);
  await choose(observer, title);
  await footer(observer, "浏览");
  const listing = observer.page.locator(".og-rooms");
  await expect(observer.page.locator(".og-empty p")).toHaveText("暂无符合条件的房间");
  await expect(listing.locator("li")).toHaveCount(0);
  const invite = team(host).locator(".club-invites");
  await open(host, invite);
  const query = invite.getByRole("searchbox", { name: "搜索可邀请的玩家" });
  await query.fill(phone.name);
  await press(host, button(invite, "搜索"));
  await invite.getByText("没有找到可邀请的玩家。", { exact: true }).waitFor();
  await expect(invite.locator(".candidate")).toHaveCount(0);
  await region(phone, regionName);
  await press(host, button(invite, "搜索"));
  const candidate = invite.locator(".candidate").filter({ hasText: phone.name });
  await press(host, candidate);
  await expect(invite.getByRole("radio", { name: "仅游戏内" })).toBeChecked();
  await press(host, button(invite, "邀请 1 人"));
  await expect(invite.locator(".sent")).toContainText("待回应");
  await expect(host.page.locator(".chairs li strong")).toHaveCount(1);
  const inbox = phone.page.locator(".club-invites");
  await open(phone, inbox);
  const offer = inbox.locator(".offer");
  await expect(offer.locator("bdi")).toHaveText(host.name);
  await expect(offer).toContainText(title);
  await expect(observer.page.locator(".club-invites,.og-rooms li")).toHaveCount(0);
  await press(phone, button(offer, "接受"));
  for (const client of [phone, host]) await waiting(client, title, "好友桌", 2);
  await expect(team(phone).locator(".team-manage")).toHaveCount(0);
  await turn(phone, true);
  await backToGame(phone);
  await waiting(phone, title, "好友桌", 2);
  await leave(phone);
  await turn(phone, false);
  await waiting(host, title, "好友桌", 1);
  // 座位先更新，邀请余位和房主菜单随后同步。等离桌成员消失且空位恢复后再定位按钮。
  const manage = team(host).locator(".team-manage");
  await expect(manage.locator("li")).toHaveCount(0);
  await expect(query).toBeEnabled();
  await open(host, manage);
  await press(host, button(manage, "解散房间"));
  await press(host, button(host.page.getByRole("dialog"), "确认解散房间"));
  await lobby(host);
}

// 仅用合成成员在发牌前互发站内消息。截图不含入桌入口、真实身份或牌面。
async function roomChat(host, phone, observer, game, images) {
  const panel = (c) => c.page.locator(".social-drawer");
  const messages = (c) => panel(c).locator(".social-bubble");
  const click = (c, name) => press(c, button(panel(c), name));
  const say = async (c, text) => {
    await panel(c).getByLabel("聊天内容").fill(text);
    await click(c, "发送");
  };

  await click(host, /^打开聊天与对局记录/);
  await say(host, "准备好了吗？我们来一局吧。");
  await expect(panel(phone).locator(".social-badge")).toHaveText("1");
  await click(phone, /^打开聊天与对局记录/);
  await expect(messages(phone)).toHaveCount(1);
  await say(phone, "好呀，我已经到桌了。");
  await expect(messages(host)).toHaveCount(2);
  await click(host, "快捷语");
  await click(host, "请多指教！");
  await expect(messages(phone)).toHaveCount(3);
  await expect(messages(phone).last()).toHaveText("请多指教！");
  for (const c of [host, phone]) {
    await expect(messages(c)).toHaveCount(3);
    images.push(await capture(c, game, "chat"));
    await click(c, "表情");
    const icons = panel(c).locator(".social-icons img");
    await expect(icons).toHaveCount(16);
    await expect
      .poll(() => icons.evaluateAll((list) => list.every((i) => i.naturalWidth > 0)))
      .toBe(true);
    images.push(await capture(c, game, "emoji"));
  }
  await click(phone, "开心");
  for (const c of [host, phone]) {
    await expect(messages(c)).toHaveCount(4);
    await expect(messages(c).last().getByRole("img", { name: "开心" })).toBeVisible();
  }
  await click(host, "表情");
  await backToGame(phone);
  await expect(messages(phone)).toHaveCount(4);
  await expect(observer.page.locator(".social-drawer")).toHaveCount(0);
  await press(phone, button(panel(phone), /^屏蔽 /).first());
  await expect(messages(phone)).toHaveCount(2);
  await expect(messages(host)).toHaveCount(4);
  await click(phone, "聊天设置");
  await click(phone, "取消屏蔽");
  await click(phone, "关闭娱乐互动");
  await expect(button(panel(phone), "恢复娱乐互动")).toHaveAttribute("aria-pressed", "true");
  await click(phone, "聊天");
  await expect(panel(phone).getByLabel("聊天内容")).toHaveCount(0);
  await expect(messages(phone)).toHaveCount(0);
  await click(phone, "对局记录");
  await expect(panel(phone).locator(".social-log")).toBeVisible();
  await click(phone, "聊天设置");
  await click(phone, "恢复娱乐互动");
  await click(phone, "聊天");
  await expect(panel(phone).getByLabel("聊天内容")).toBeEnabled();
  await expect(messages(phone)).toHaveCount(4);
  for (const c of [host, phone]) await click(c, "收起聊天与对局记录");
}

async function publicTable(players, observer, title, game, images) {
  const [host, phone] = players;
  await choose(host, title);
  await footer(host, "创建房间");
  const dialog = host.page.getByRole("dialog", { name: "创建公开房间", exact: true });
  await expect(dialog).toContainText(title);
  await press(host, button(dialog, "创建免费房间"));
  await waiting(host, title, "公开桌", 1);
  const manage = team(host).locator(".team-manage");
  const state = team(host).locator(".team-state");
  await expect(state).toContainText("未开启观战");
  await open(host, manage);
  await press(host, button(manage, "允许观战"));
  await expect(state).toContainText("允许同区观战");
  await choose(phone, title);
  await footer(phone, "浏览");
  const row = phone.page.locator(".og-rooms li").filter({ hasText: title });
  await expect(row.locator(".og-owner bdi")).toHaveText(host.name);
  await press(phone, button(row, /^加入/));
  await waiting(phone, title, "公开桌", 2);
  await waiting(host, title, "公开桌", 2);
  if (game === "x1") await roomChat(host, phone, observer, game, images);
  await turn(phone, true);
  images.push(await capture(phone, game, "waiting"));
  await turn(phone, false);
  // 象棋只有一个空位，先离开，再验证快速加入确实回到同一位房主的桌。
  if (players.length === 2) {
    await leave(phone);
    await waiting(host, title, "公开桌", 1);
  }
  for (let i = players.length === 2 ? 1 : 2; i < players.length; i++) {
    const player = players[i];
    await choose(player, title);
    await footer(player, "快速加入");
    await waiting(player, title, "公开桌", i + 1);
    await waiting(host, title, "公开桌", i + 1);
  }
  await choose(observer, title);
  await expect(button(dock(observer), /^观战/)).toContainText("观战 0");
  for (const [i, client] of players.entries()) {
    await press(client, button(client.page.locator("main.waiting"), "准备"));
    if (i < players.length - 1)
      await expect(host.page.locator(".chairs li small").filter({ hasText: "已准备" })).toHaveCount(
        i + 1,
      );
  }
  for (const { page } of players) {
    await page.locator(".club.playing").waitFor();
    await page.locator(`.club.playing ${games[game][1]}`).first().waitFor({ state: "attached" });
  }
  await backToGame(phone);
  await phone.page.locator(".club.playing").waitFor();
  assert.equal(phone.counts.ready, 1);
}

async function watch(observer, players, game, title, images) {
  const { page } = observer;
  await expect(button(dock(observer), /^观战/)).toContainText("观战 1");
  await footer(observer, /^观战/);
  await press(observer, button(page.locator(".og-rooms"), `观战${title}`));
  const watch = page.locator(`[data-watch-table] .watch-table[data-game="${game}"]`);
  await expect(watch.locator(".watch-caption")).toContainText("只读观战");
  await watch.locator(".watch-scene[inert]").waitFor();
  const clock = watch.locator(games[game][2]);
  await expect(clock).toBeVisible();
  await expect(clock).toContainText(/\d/);
  // 原 friend-watch 所查的观战禁用操作，另防新大厅和聊天入口残留。
  await expect(
    watch.locator(
      ".d-controls,.m-hand,.m-exchange,.moves,.fw-hand,.fw-note,.fw-actions,.fh-hand button,.fh-options,.fh-wire,.fh-moves button,.x-grid button:enabled",
    ),
  ).toHaveCount(0);
  await expect(
    page.locator(".social-drawer,.og-lobby,.club-team,.chairs,.club.playing"),
  ).toHaveCount(0);
  const text = await watch.evaluate((el) =>
    [el.textContent, ...Array.from(el.querySelectorAll("[aria-label]"), (n) => n.ariaLabel)].join(
      " ",
    ),
  );
  for (const player of players) assert(!text.includes(player.name));
  await expect(
    page.locator("[data-watch-table] :is(button,a,input,select,[role=button]):not([inert] *)"),
  ).toHaveCount(1);
  images.push(await capture(observer, game, "watch"));
  await press(observer, button(page, "退出观战"));
  await lobby(observer);
  await expect(page.locator(".og-filters")).toBeVisible();
  await choose(observer, title);
}

export async function checkWebClub(lab, game, { browser: provided } = {}) {
  assert.equal(process.env.NODE_ENV, "test");
  const target = new URL(lab.front.target);
  assert(target.protocol === "http:" && target.hostname === "127.0.0.1" && target.port);
  assert(Object.hasOwn(games, game));
  const plan = lab.plans.find((row) => row.game === game);
  const other = lab.plans.find((row) => row.game === (game === "fog" ? "fuse" : "fog"));
  const [title] = games[game];
  const [first, second] = lab.areas;
  assert(plan && other && first && second && first !== second);
  const browser = provided ?? (await lab.front.launch());
  const contexts = [];
  const images = [];
  let stage = "登录和授权选区";
  try {
    const players = [];
    for (let i = 0; i < plan.count; i++) {
      const client = await login(browser, lab, plan, i, i === 1, contexts);
      await region(client, i === 1 ? second : first);
      players.push(client);
    }
    const observer = await login(browser, lab, other, 0, false, contexts);
    await region(observer, first);
    const [host, phone] = players;
    stage = "六款大厅和规则返回";
    // 快速切换六张卡片仅更新本地选择，不能因此写到房间。
    for (const [name] of Object.values(games)) await choose(host, name);
    assert.equal(host.counts.create, undefined);
    await choose(host, title);
    await footer(host, "规则");
    await press(host, button(host.page.getByRole("dialog"), "返回大厅"));
    await expect(dock(host)).toHaveAttribute("aria-label", `${title}操作`);
    images.push(await capture(host, game, "lobby"));
    await choose(phone, title);
    images.push(await capture(phone, game, "mobile"));
    stage = "好友桌、跨区隔离与同区邀请";
    await friends(host, phone, observer, title, first);
    stage = "公开桌、点选加入、快速加入与准备";
    await publicTable(players, observer, title, game, images);
    stage = "只读观战和返回";
    await watch(observer, players, game, title, images);
    stage = "逐席离桌";
    for (const player of players) await leave(player);
    stage = "核对授权、连接和操作次数";
    for (const { counts } of [...players, observer]) {
      assert.equal(counts.authorization, 1);
      assert.equal(counts.links, 1);
      assert.equal(counts.errors, 0);
    }
    assert.equal(host.counts.create, 2);
    assert.equal(host.counts.invite, 1);
    assert.equal(host.counts.disband, 1);
    assert.equal(phone.counts.accept, 1);
    assert.equal(phone.counts.join, 1);
    assert.equal(observer.counts.watch, 1);
    assert.equal(observer.counts.watchExit, 1);
    for (const [i, { counts }] of players.entries()) {
      assert.equal(counts.ready, 1);
      assert.equal(counts.leave, i === 1 ? (players.length === 2 ? 3 : 2) : 1);
      if (i >= 2 || (i === 1 && players.length === 2)) assert.equal(counts.quick, 1);
    }
    return {
      game,
      players: plan.count,
      logins: plan.count + 1,
      windows: "桌面、手机横竖屏、合成可见性事件",
      rooms: ["好友桌", "公开桌"],
      watch: "只读并退出",
      images,
    };
  } catch (error) {
    const frame =
      error?.stack
        ?.match(/(?:browser|client)\.mjs:\d+:\d+/g)
        ?.slice(0, 3)
        .join(" / ") ?? "未知";
    throw Error(`${game} 网页大厅验收未通过 · ${stage} · ${frame}`);
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    if (!provided) await browser.close();
  }
}
