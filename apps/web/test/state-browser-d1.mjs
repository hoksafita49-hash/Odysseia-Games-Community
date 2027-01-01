import assert from "node:assert/strict";
import { d1Frames, d1SpectatorFrames, d1Straight } from "./state-d1.ts";

const points = ["大王", "小王", "2", "A", "K", "Q", "J", "10", "9", "8", "7", "6", "5", "4", "3"];

// 固定发牌轨迹的独立数值判例，顺序与记牌器显示一致。
const initialCounts = [0, 0, 2, 3, 3, 2, 3, 3, 2, 3, 3, 2, 3, 3, 2];
const afterReply = [0, 0, 2, 3, 3, 2, 3, 3, 2, 3, 3, 2, 3, 2, 2];

export async function check({ page, mobile, show, writes, shot }) {
  const own = d1Frames();
  const spectators = d1SpectatorFrames();

  assert.equal(own.length, 15);
  assert.equal(spectators.length, own.length);

  const expectedWrites = [];
  const root = page.locator(".d-table.dv-root");
  const hand = root.locator(".d-hand button");
  const selected = root.locator('.d-hand button[aria-pressed="true"]');
  const moves = root.locator(".moves");
  const status = root.locator('.d-stage [role="status"]');
  const panel = root.locator(".v-counter");
  const shortcut = root.locator(".v-shortcut");
  const settingsPanel = root.locator(".v-settings");

  const button = (name) => root.getByRole("button", { name, exact: true });
  const settings = button("对局设置");
  const counterSwitch = root.getByRole("switch", {
    name: "记牌器",
    exact: true,
  });

  async function operate(control) {
    await control.waitFor({ state: "visible" });
    assert(await control.isEnabled(), "目标控件不可操作");
    if (mobile) await control.tap();
    else await control.press("Enter");
  }

  async function unchanged() {
    assert.deepEqual(await writes(), expectedWrites, "出现额外或错误的提交意图");
  }

  async function handState(count, enabled) {
    assert.equal(await hand.count(), count, "本人手牌张数不符");
    assert.equal(await root.locator(".d-hand button:visible").count(), count);
    assert.equal(await root.locator(".d-hand button:enabled").count(), enabled ? count : 0);
    assert.equal(await root.locator(".d-hand button:disabled").count(), enabled ? 0 : count);
  }

  async function checkCounts(expected) {
    await panel.waitFor({ state: "visible" });
    assert.equal(await panel.locator(".dv-caption").innerText(), "未出牌数（不含本人手牌）");

    // D1 两档均为完整横向点数条，不能因窄屏丢失点数或只显示部分数字。
    const labels = panel.locator(".dv-points strong:visible");
    const digits = panel.locator(".dv-points output:visible");
    assert.equal(await labels.count(), 15);
    assert.equal(await digits.count(), 15);
    assert.deepEqual(await labels.allTextContents(), points);

    const raw = await digits.allTextContents();
    assert(
      raw.every((value) => /^[0-4]$/.test(value)),
      "记牌器出现空值或越界数字",
    );
    const actual = raw.map(Number);
    assert.deepEqual(actual, expected, "当前 DOM 计数与真实轨迹不符");

    assert.equal(
      actual.reduce((sum, value) => sum + value, 0),
      expected.reduce((sum, value) => sum + value, 0),
    );
  }

  async function openSettings() {
    await operate(settings);
    await settingsPanel.waitFor({ state: "visible" });
    assert.equal(await settings.getAttribute("aria-expanded"), "true");
  }

  async function closeSettings() {
    if (mobile) {
      await operate(settings);
    } else {
      await page.keyboard.press("Escape");
    }
    await settingsPanel.waitFor({ state: "detached" });
    assert.equal(await settings.getAttribute("aria-expanded"), "false");
    if (!mobile) {
      assert(await settings.evaluate((el) => el === document.activeElement), "设置焦点未归还");
    }
  }

  async function enableCounter() {
    assert.equal(await shortcut.count(), 0);
    assert.equal(await panel.count(), 0);

    await openSettings();
    assert.equal(await counterSwitch.getAttribute("aria-checked"), "false");
    await operate(counterSwitch);

    await settingsPanel.waitFor({ state: "detached" });
    await panel.waitFor({ state: "visible" });
    assert.equal(await shortcut.getAttribute("aria-expanded"), "true");

    if (!mobile) {
      assert(await shortcut.evaluate((el) => el === document.activeElement), "快捷入口未接收焦点");
    }
    await unchanged();
  }

  async function choose(view, entity, label) {
    assert(view.self, "缺少本人投影，不能选牌");
    const cards = [...view.self.hand].sort((a, b) => b - a);
    const index = cards.indexOf(entity);
    assert(index >= 0, "所选实体不在当前获准手牌中");

    const card = hand.nth(index);
    assert.equal(await card.getAttribute("aria-label"), `${index + 1} · ${label}`);
    assert.equal(await card.getAttribute("aria-pressed"), "false");
    await operate(card);
    assert.equal(await card.getAttribute("aria-pressed"), "true");
    assert.equal(await selected.count(), 1);
    assert(await button("出牌").isEnabled());
    await unchanged();
  }

  async function submit(view, name, action) {
    await operate(button(name));
    expectedWrites.push({
      gameId: view.gameId,
      expectedVersion: view.version,
      action,
    });

    await moves.waitFor({ state: "detached" });
    await unchanged();
    assert.equal(await root.locator(".d-hand button:enabled").count(), 0);
  }

  await unchanged();
  await show(own[0]);
  await root.waitFor({ state: "visible" });
  assert.equal(await root.count(), 1);

  // 保留根元素引用，防止宿主重挂载掩盖同实例状态残留。
  const firstRoot = await root.elementHandle();
  assert(firstRoot, "斗地主牌桌未挂载");

  async function display(view) {
    await show(view);
    await root.waitFor({ state: "visible" });
    assert.equal(await root.count(), 1);
    assert(
      await root.evaluate((node, original) => node === original, firstRoot),
      "切换投影时牌桌根节点被替换",
    );
    await unchanged();
  }

  async function observe(index) {
    const publicView = spectators[index];
    assert.equal(publicView.gameId, own[index].gameId);
    assert.equal(publicView.version, own[index].version);
    assert.equal(publicView.self, null);
    assert(!Object.hasOwn(publicView, "viewerSeat"));

    await display(publicView);
    assert.equal(await status.innerText(), "公开观战");

    for (const selector of [
      ".d-controls",
      ".d-hand",
      ".dv-peek",
      ".moves",
      ".v-shortcut",
      ".v-counter",
      ".dv-tally",
    ]) {
      assert.equal(await root.locator(selector).count(), 0, `观战残留 ${selector}`);
    }

    // 公开设置仍然可达，但不能保留个人记牌器开关。
    await openSettings();
    assert.equal(await counterSwitch.count(), 0);
    assert.equal(await settingsPanel.getByRole("switch").count(), 2);
    await closeSettings();
    await unchanged();
  }

  async function returnToSeat(index, enabled, expected) {
    const view = own[index];
    assert(view.self, "回席缺少真实本人投影");
    assert.equal(view.preferenceKey, undefined);

    await display(view);
    await handState(view.self.hand.length, enabled);
    assert.equal(await selected.count(), 0);
    assert.equal(await shortcut.count(), 0);
    assert.equal(await panel.count(), 0);

    // 轨迹没有持久偏好命名空间，回席后必须通过真实开关重新启用。
    await enableCounter();
    await checkCounts(expected);
    await unchanged();
  }

  try {
    // 首叫和抢地主阶段，底牌未授权翻开。
    await handState(17, false);
    assert.equal(await root.locator(".d-bottom .dv-back").count(), 3);
    assert.equal(await status.innerText(), "轮到你叫地主");
    assert.equal(await shortcut.count(), 0);

    await enableCounter();
    assert.equal(await panel.innerText(), "等待定地主");
    assert.equal(await panel.locator("output").count(), 0);
    await shot("d1-bidding");

    await submit(own[0], "叫地主", { type: "call", yes: true });

    for (const index of [1, 2]) {
      await display(own[index]);
      await handState(17, false);
      assert.equal(await moves.count(), 0);
      assert.equal(await root.locator(".d-bottom .dv-back").count(), 3);
      assert.equal(await panel.innerText(), "等待定地主");
    }

    await display(own[3]);
    assert.equal(await status.innerText(), "轮到你抢地主");
    await submit(own[3], "抢地主", { type: "rob", yes: true });

    // 地主确定，真实底牌归入本人手牌。
    await display(own[4]);
    await handState(20, false);
    assert.equal(await root.locator(".d-bottom .dv-back").count(), 0);
    assert.equal(await root.locator(".d-bottom .dv-index.top:visible").count(), 3);
    await checkCounts(initialCounts);

    await submit(own[4], "不加倍", { type: "double", yes: false });
    await display(own[5]);
    assert.equal(await status.innerText(), "已锁定，等待统一揭晓");
    assert.equal(await moves.count(), 0);
    await handState(20, false);
    await checkCounts(initialCounts);
    await shot("d1-double-locked");

    // 固定截止揭晓，先选小王，通过实际快捷入口收起和展开。
    await display(own[6]);
    await handState(20, true);
    assert.equal(await status.innerText(), "轮到你出牌");
    assert(await button("出牌").isDisabled());
    assert(await button("重选").isDisabled());
    assert.equal(await button("不出").count(), 0);

    await choose(own[6], 52, "小王");
    await operate(button("收起记牌器"));
    assert.equal(await panel.count(), 0);
    assert.equal(await selected.count(), 1);

    await operate(button("展开记牌器"));
    await checkCounts(initialCounts);
    assert.equal(await selected.count(), 1);
    await unchanged();
    await shot("d1-selected");

    // 同局同版切换公开受众，未提交的选牌不能跨越权限变化。
    await observe(6);
    await shot("d1-spectator");
    await returnToSeat(6, true, initialCounts);
    assert(await button("出牌").isDisabled());
    assert(await button("重选").isDisabled());

    // 按真实轨迹重新选择并打出大王。
    await choose(own[6], 53, "大王");
    await submit(own[6], "出牌", { type: "play", cards: [53] });
    assert.equal(await status.innerText(), "等待确认");

    for (const index of [7, 8]) {
      await display(own[index]);
      await handState(19, false);
      assert.equal(await selected.count(), 0);
      assert.equal(await moves.count(), 0);
      assert.equal(await root.locator(".dv-trick").getAttribute("aria-label"), "1 号出牌 · 大王");
      assert.equal(await hand.first().getAttribute("aria-label"), "1 · 小王");
      await checkCounts(initialCounts);
    }

    // 两过清桌，手牌已经减张，本人出牌不重复扣减未出数。
    await display(own[9]);
    await handState(19, true);
    assert.equal(await root.locator(".dv-trick").count(), 0);
    assert.equal(await button("不出").count(), 0);
    assert.equal(await selected.count(), 0);
    assert(await button("出牌").isDisabled());
    await checkCounts(initialCounts);
    await shot("d1-cleared");

    // 同版快照恢复后继续使用原实例和已展开的计数器。
    await display(own[10]);
    await handState(19, true);
    assert.equal(await selected.count(), 0);
    await checkCounts(initialCounts);

    // 两张 3 使用实际排序位置区分，末张应提交实体 0。
    await choose(own[10], 0, "3");
    await submit(own[10], "出牌", { type: "play", cards: [0] });

    await display(own[11]);
    await handState(18, false);
    assert.equal(await root.locator(".dv-trick").getAttribute("aria-label"), "1 号出牌 · 3");
    await checkCounts(initialCounts);

    // 在观战期间接收真实对手跟牌，仅保留公开桌牌。
    await observe(11);
    await observe(12);
    assert.equal(await root.locator(".dv-trick").getAttribute("aria-label"), "2 号出牌 · 4");
    await shot("d1-public-reply");

    // 回席从最新完整投影重建，只有 4 的未出数减少一张。
    await returnToSeat(12, false, afterReply);
    assert.equal(await moves.count(), 0);
    await shot("d1-return-count");

    await display(own[13]);
    await handState(18, true);
    assert(await button("不出").isEnabled());
    assert(await button("出牌").isDisabled());
    await checkCounts(afterReply);
    await submit(own[13], "不出", { type: "pass" });

    await display(own[14]);
    await handState(18, false);
    assert.equal(await root.locator(".dv-trick").count(), 0);
    assert.equal(await moves.count(), 0);
    assert.equal(await selected.count(), 0);
    await checkCounts(afterReply);

    // 同版再次投递，不重新累计或产生提交。
    await display(own[14]);
    await checkCounts(afterReply);
    assert.equal(expectedWrites.length, 6);
    await unchanged();
    await shot("d1-final-clear");

    // 短屏的农民身份可能换行。逐张检查旋转后的牌边，不能只看牌组中央。
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 568 });
      await display(d1Straight());
      assert.equal(await root.locator(".near .v-name").innerText(), "青舟");
      assert.equal(await root.locator(".left .dv-mark").innerText(), "不要");
      const clear = await root.evaluate((table) => {
        const boxes = (selector) =>
          Array.from(table.querySelectorAll(selector), (el) => el.getBoundingClientRect());
        const cards = boxes(".dv-trick .dv-paper");
        const names = boxes(".dv-seat .v-name");
        const seats = [...names, ...boxes(".dv-seat :is(.v-seat-button, .dv-mark)")];
        if (cards.length !== 5 || names.length !== 3) return false;
        return cards.every((c) =>
          seats.every(
            (s) => c.bottom <= s.top || c.top >= s.bottom || c.right <= s.left || c.left >= s.right,
          ),
        );
      });
      assert(clear, "320×568 顺子遮挡昵称、座位按钮或过牌提示");
    }
  } finally {
    await firstRoot.dispose();
  }
}
