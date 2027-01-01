import assert from "node:assert/strict";
import { checkHandLayout } from "./hand-layout.mjs";
import { m1Frames } from "./state-m1.ts";

export async function check({ page, mobile, show, writes, shot }) {
  const frames = m1Frames();
  const offered = frames[1];
  const claimed = frames[7];

  const table = page.locator('.m-table[aria-label="大众麻将"]');
  const status = table.locator('.m-bar [role="status"]');
  const hand = table.locator(".m-hand button");
  const moves = table.locator(".moves");
  const pongs = moves.locator('button[data-move="pong"]');
  const confirm = moves.locator(":scope > button:last-child");
  const guide = table.locator(".mj-guide");
  const shortcut = table.locator(".v-shortcut");
  const panel = table.locator(".v-counter");
  const settings = table.getByRole("button", { name: "对局设置", exact: true });
  const counterSwitch = table.getByRole("switch", { name: "记牌器", exact: true });
  const river = table.locator(".mj-river-grid .tile");
  const melds = table.locator(".side-1 .mj-melds");

  // 桌面只用真实键盘导航，窄屏只用触控。
  async function activate(target) {
    assert.equal(await target.count(), 1, "操作控件必须唯一");
    assert.ok(await target.isVisible(), "操作控件不可见");
    assert.ok(await target.isEnabled(), "操作控件不可用");

    if (mobile) {
      await target.tap();
      return;
    }

    const focused = target.and(page.locator(":focus"));
    const limit = (await page.locator("button:visible").count()) + 8;
    for (let i = 0; i < limit && !(await focused.count()); i++) {
      await page.keyboard.press("Tab");
    }
    assert.equal(await focused.count(), 1, "键盘无法到达目标控件");
    await page.keyboard.press("Enter");
  }

  async function frame(index) {
    const view = frames[index];
    assert.ok(view, `缺少大众麻将投影帧 ${index}`);
    await show(view);
    assert.equal(await table.count(), 1);
    assert.ok(await table.isVisible());
    assert.equal(await table.getAttribute("data-stage"), view.stage);
  }

  async function checkHand(view, enabled) {
    const tiles = view.mine.hand.concealed;
    assert.equal(await hand.count(), tiles.length);
    assert.equal(await table.locator(".m-hand button:visible").count(), tiles.length);
    assert.equal(await table.locator(".m-hand .tile svg:visible").count(), tiles.length);
    assert.equal(await table.locator(".m-hand button:enabled").count(), enabled ? tiles.length : 0);
    assert.equal(
      await table.locator(".m-hand button:disabled").count(),
      enabled ? 0 : tiles.length,
    );

    const positions = await hand.evaluateAll((buttons) =>
      buttons.flatMap((button, index) =>
        button.querySelector('svg[aria-label="2万"]') ? [index] : [],
      ),
    );
    assert.deepEqual(
      positions,
      tiles.flatMap((tile, index) => (Math.floor(tile / 4) === 1 ? [index] : [])),
      "本人手牌中的同面牌位置不符",
    );
  }

  async function checkSelection(view, expected) {
    const positions = await hand.evaluateAll((buttons) =>
      buttons.flatMap((button, index) =>
        button.getAttribute("aria-pressed") === "true" ? [index] : [],
      ),
    );
    const marked = await hand.evaluateAll((buttons) =>
      buttons.flatMap((button, index) => (button.classList.contains("marked") ? [index] : [])),
    );
    assert.deepEqual(marked, positions, "高亮与选中状态不一致");
    assert.deepEqual(
      positions.map((index) => view.mine.hand.concealed[index]).sort((a, b) => a - b),
      [...expected].sort((a, b) => a - b),
      "高亮的手牌实体不符",
    );
  }

  async function publicOnly(index, message) {
    await frame(index);
    assert.equal(await status.innerText(), message);
    assert.equal(await guide.count(), 0);
    assert.equal(await table.locator(".m-hand, .moves, .mj-count, .v-shortcut").count(), 0);
    assert.equal(await panel.count(), 0);
    assert.equal(await table.locator(".m-area button").count(), 0);
    assert.equal(await table.getByText("已锁定，等待统一揭晓").count(), 0);
    await activate(settings);
    const popup = table.locator(".v-settings");
    await popup.waitFor({ state: "visible" });
    assert.equal(await settings.getAttribute("aria-expanded"), "true");
    assert.equal(await counterSwitch.count(), 0);
    if (mobile) await settings.tap();
    else await page.keyboard.press("Escape");
    await popup.waitFor({ state: "detached" });
    assert.equal(await settings.getAttribute("aria-expanded"), "false");
    if (!mobile) assert.equal(await settings.and(page.locator(":focus")).count(), 1);
  }

  async function enableCounter(urgent) {
    await activate(settings);
    assert.equal(await counterSwitch.getAttribute("aria-checked"), "false");
    await activate(counterSwitch);
    assert.equal(await settings.getAttribute("aria-expanded"), "false");
    assert.ok(await shortcut.isVisible());
    assert.equal(await shortcut.isDisabled(), urgent);
    assert.equal(await shortcut.getAttribute("aria-expanded"), String(!urgent));
    assert.equal(await panel.count(), urgent ? 0 : 1);

    // 组件主动将焦点交给可用的快捷键，急迫期则返回设置。
    if (!mobile) {
      const target = urgent ? settings : shortcut;
      assert.equal(await target.and(page.locator(":focus")).count(), 1);
    }
  }

  async function checkCounter() {
    assert.ok(await panel.isVisible());
    assert.ok(await panel.getByRole("heading", { name: "桌面已见" }).isVisible());
    assert.equal(await panel.locator('[role="status"]').count(), 0);

    const tabs = panel.locator(".mj-tabs button");
    const rows = panel.locator(".mj-count-row");
    const names = ["万", "条", "筒", "风箭"];
    assert.equal(await rows.count(), 4);
    assert.equal(await tabs.count(), 4);
    assert.equal(await tabs.first().isVisible(), mobile);
    assert.equal(await panel.locator(".mj-count-row b").count(), 34);

    for (const index of [1, 2, 3, 0]) {
      const tab = tabs.nth(index);
      const row = rows.nth(index);

      if (mobile) {
        assert.equal(await tab.innerText(), names[index]);
        await activate(tab);
        assert.equal(await tab.getAttribute("aria-pressed"), "true");
        assert.equal(await panel.locator('.mj-tabs [aria-pressed="true"]').count(), 1);
        assert.equal(await panel.locator(".mj-count-row:visible").count(), 1);
      } else {
        assert.equal(await panel.locator(".mj-count-row:visible").count(), 4);
      }

      assert.ok(await row.isVisible());
      const digits = row.locator("b:visible");
      const expected = Array(index === 3 ? 7 : 9).fill("0");
      if (index === 0) expected[1] = "3";
      assert.deepEqual(await digits.allTextContents(), expected, `${names[index]}已见数不符`);
    }

    const two = panel.locator('[aria-label="2万 已见 3 张"]');
    assert.ok(await two.isVisible());
    assert.equal(await two.locator("b").innerText(), "3");
    const values = (await rows.locator("b").allTextContents()).map(Number);
    assert.equal(
      values.reduce((sum, value) => sum + value, 0),
      3,
      "已领取的河牌重复计数",
    );
  }

  const choices = offered.mine.actions.filter(
    (action) => action.kind === "respond" && action.choice.kind === "pong",
  );
  assert.deepEqual(
    choices.map((action) => action.choice.tiles),
    [
      [5, 6],
      [5, 7],
      [6, 7],
    ],
  );
  const expectedWrites = [
    {
      gameId: offered.gameId,
      expectedVersion: offered.version,
      action: choices[2],
    },
  ];

  await frame(0);
  assert.equal(await hand.count(), 14);
  assert.equal(await guide.innerText(), "摸到5筒 · 选牌后确认");
  const drawn = table.locator(".m-hand button.mj-drawn");
  assert.equal(await drawn.count(), 1);
  assert.ok(await hand.last().evaluate((button) => button.classList.contains("mj-drawn")));
  await activate(drawn);
  await checkSelection(frames[0], [53]);
  assert.equal(await confirm.innerText(), "确认打5筒");
  const discard = hand.nth(frames[0].mine.hand.concealed.indexOf(4));
  await activate(discard);
  await frame(0);
  await checkSelection(frames[0], [4]);
  assert.equal(await guide.innerText(), "已选2万 · 再点取消");
  assert.equal(await confirm.innerText(), "确认打2万");
  await checkHandLayout(page, 14);
  await activate(discard);
  await checkSelection(frames[0], []);
  assert.ok(await confirm.isDisabled());
  assert.deepEqual(await writes(), []);

  // 同窗切换为旁观，再回到本人，不能恢复未提交的旧选择。
  await frame(1);
  assert.equal(await status.innerText(), "1 号打出 2万");
  assert.equal(await guide.innerText(), "确认后锁定");
  assert.equal(await river.count(), 1);
  assert.equal(await river.locator('svg[aria-label="2万"]').count(), 1);
  await checkHand(offered, false);
  assert.deepEqual(await pongs.allInnerTexts(), ["碰"]);
  assert.ok(await confirm.isDisabled());
  await activate(pongs);
  await checkSelection(offered, [6, 7]);
  assert.ok(await confirm.isEnabled());

  await publicOnly(2, "1 号打出 2万");
  await frame(1);
  await checkSelection(offered, []);
  assert.ok(await confirm.isDisabled());
  assert.equal(await moves.locator('[aria-pressed="true"]').count(), 0);
  assert.deepEqual(await writes(), []);

  // 急迫期可开偏好，但实际快捷键禁用，面板不得展开。
  await enableCounter(true);
  const kong = moves.locator('button[data-move="openKong"]');
  await activate(kong);
  await checkSelection(offered, [5, 6, 7]);
  assert.equal(await kong.getAttribute("aria-pressed"), "true");
  assert.equal(await confirm.innerText(), "确认杠");
  await activate(pongs);
  await checkSelection(offered, [6, 7]);
  assert.equal(await pongs.getAttribute("aria-pressed"), "true");
  assert.equal(await kong.getAttribute("aria-pressed"), "false");
  assert.equal(await moves.locator('[aria-pressed="true"]').count(), 1);
  assert.equal(await confirm.innerText(), "确认碰");
  assert.ok(await confirm.isEnabled());
  assert.deepEqual(await writes(), []);
  await shot("m1-pong-third");

  await activate(confirm);
  assert.deepEqual(await writes(), expectedWrites);
  assert.equal(await moves.count(), 0);
  assert.equal(await status.innerText(), "等待同步");
  await checkHand(offered, false);

  // 重送原始同窗投影不等于明确拒绝，不能再次开放提交。
  await frame(1);
  assert.equal(await moves.count(), 0);
  assert.equal(await status.innerText(), "等待同步");
  await checkSelection(offered, []);
  assert.deepEqual(await writes(), expectedWrites);

  // 锁碰前后及快照恢复后的观战视角只显示同一公开弃牌。
  for (const index of [3, 5]) {
    await frame(index);
    assert.equal(await status.innerText(), "已锁定，等待统一揭晓");
    assert.equal(await moves.count(), 0);
    assert.equal(await panel.count(), 0);
    assert.equal(await melds.count(), 0);
    assert.equal(await river.count(), 1);
    await checkHand(frames[index], false);
    await checkSelection(frames[index], []);
    assert.deepEqual(await writes(), expectedWrites);
    if (index === 5) await shot("m1-locked-restored");

    await publicOnly(index + 1, "1 号打出 2万");
    assert.equal(await river.count(), 1);
    assert.equal(await melds.count(), 0);
    assert.deepEqual(await writes(), expectedWrites);
  }
  await shot("m1-spectator-restored");

  // 到点裁决后只保留实体 5。公开河牌移除，明碰展示三张。
  await frame(7);
  assert.equal(await status.innerText(), "请选择操作");
  assert.equal(await guide.innerText(), "选一张手牌后确认");
  assert.equal(await drawn.count(), 0);
  assert.equal(await hand.count(), 11);
  await checkHand(claimed, true);
  await checkSelection(claimed, []);
  assert.ok(await confirm.isDisabled());
  assert.equal(await pongs.count(), 0);
  assert.equal(await river.count(), 0);
  assert.equal(await melds.locator('.tile svg[aria-label="2万"]:visible').count(), 3);
  assert.equal(await table.locator('.m-hand svg[aria-label="2万"]').count(), 1);
  assert.deepEqual(
    claimed.mine.hand.concealed.filter((tile) => Math.floor(tile / 4) === 1),
    [5],
  );

  // 无 preferenceKey，切换观战后应重新通过设置开启本次挂载的记牌器。
  assert.equal(await shortcut.count(), 0);
  await enableCounter(false);
  await checkCounter();
  await shot("m1-claimed-counter");
  await activate(shortcut);
  assert.equal(await panel.count(), 0);
  assert.equal(await shortcut.getAttribute("aria-expanded"), "false");

  // 验证保留实体实际可选，不继续提交第二个动作。
  const retained = claimed.mine.hand.concealed.indexOf(5);
  assert.ok(retained >= 0);
  await activate(hand.nth(retained));
  await checkSelection(claimed, [5]);
  assert.equal(await confirm.innerText(), "确认打2万");
  assert.ok(await confirm.isEnabled());

  await publicOnly(8, "仅查看公开牌桌");
  assert.equal(await river.count(), 0);
  assert.equal(await melds.locator('.tile svg[aria-label="2万"]:visible').count(), 3);
  await shot("m1-claimed-public");

  await frame(7);
  await checkHand(claimed, true);
  await checkSelection(claimed, []);
  assert.ok(await confirm.isDisabled());
  assert.equal(await shortcut.count(), 0);
  assert.deepEqual(await writes(), expectedWrites);
}
