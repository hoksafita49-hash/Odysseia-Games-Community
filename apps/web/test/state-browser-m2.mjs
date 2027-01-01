import { strict as assert } from "node:assert";
import { checkHandLayout } from "./hand-layout.mjs";
import { m2Frames } from "./state-m2.ts";

export async function check({ page, mobile, show, writes, shot }) {
  const frames = m2Frames();
  assert.equal(frames.length, 14, "四川真实投影帧数变化");

  const table = page.locator(".m-table.m-sichuan");
  const hand = table.locator(".m-hand button");
  const moves = table.locator(".m-bar .moves");
  const status = table.locator(".m-bar [role=status]");
  const records = table.locator(".m-exchange");
  const shortcut = table.locator(".v-shortcut");
  const panel = table.locator(".v-counter");
  const settings = table.getByRole("button", { name: "对局设置", exact: true });
  const counterSwitch = table.getByRole("switch", { name: "记牌器", exact: true });

  const button = (name) => table.getByRole("button", { name, exact: true });
  const expectedWrites = [];
  let root;

  function frame(index) {
    const view = frames[index];
    assert.ok(view, `缺少四川真实投影帧 ${index}`);
    assert.equal(view.variant, "四川麻将");
    return view;
  }

  async function visible(locator, message) {
    await locator.waitFor({ state: "visible" });
    assert.equal(await locator.count(), 1, message);
    assert.ok(await locator.isVisible(), message);
  }

  async function focused(locator) {
    return locator.evaluate((element) => element === document.activeElement);
  }

  // 桌面只通过 Tab 寻找焦点，不直接修改焦点、按钮属性或组件状态。
  async function operate(locator) {
    await visible(locator, "操作目标缺失或不可见");
    assert.ok(await locator.isEnabled(), "操作目标被禁用");

    if (mobile) {
      await locator.tap();
      return;
    }

    for (let step = 0; step < 64; step++) {
      if (await focused(locator)) {
        await page.keyboard.press("Enter");
        return;
      }
      await page.keyboard.press("Tab");
    }
    assert.fail("键盘无法到达指定控件");
  }

  async function checkWrites() {
    assert.deepEqual(await writes(), expectedWrites, "意图内容或累计提交次数不符");
  }

  async function display(index) {
    const view = frame(index);
    await show(view);
    await visible(table, "四川麻将桌未挂载");
    assert.equal(await table.getAttribute("data-stage"), view.stage);

    if (!root) {
      root = await table.elementHandle();
      assert.ok(root, "无法取得四川麻将桌根节点");
    } else {
      assert.ok(
        await root.evaluate((element) => element.isConnected),
        "切换真实投影时重建了麻将桌根节点",
      );
    }

    assert.equal(await table.locator(".m-seat").count(), 4);
    assert.equal(await hand.count(), view.mine?.hand.concealed.length ?? 0);
    await checkWrites();
    return view;
  }

  async function checkLocked() {
    assert.match(await status.innerText(), /已锁定，等待统一揭晓/);
    assert.equal(await moves.count(), 0, "已锁定仍显示操作栏");
    assert.ok((await hand.count()) > 0);
    assert.equal(await hand.locator("visible=true").count(), await hand.count());
    assert.equal(await table.locator(".m-hand button:enabled").count(), 0);
    assert.equal(await table.locator('.m-hand button[aria-pressed="true"]').count(), 0);
    await checkWrites();
  }

  async function openCounter() {
    await operate(settings);
    await visible(counterSwitch, "本人未获得记牌器开关");
    assert.equal(await counterSwitch.getAttribute("aria-checked"), "false");
    await operate(counterSwitch);

    await visible(panel, "开启后未出现记牌器");
    await visible(shortcut, "开启后未出现收起入口");
    assert.equal(await shortcut.getAttribute("aria-expanded"), "true");
    assert.equal(await shortcut.getAttribute("aria-label"), "收起记牌器");

    if (!mobile) {
      assert.ok(await focused(shortcut), "桌面开启记牌器后焦点未回到快捷入口");
    }
    await checkWrites();
  }

  // 只核对本样本已经确认的公开河牌及碰牌。
  // 预期值独立于组件计数组合函数，不读取任何暗牌或换牌记录。
  async function checkCounter(view) {
    assert.ok(view.mine, "不能从旁观帧开启个人记牌器");
    await visible(panel, "当前没有可读的记牌面板");
    assert.match(await panel.innerText(), /仅统计弃牌和明示副露/);
    assert.doesNotMatch(await panel.innerText(), /本局记录不完整/);

    const expected = Array(27).fill(0);
    assert.equal(view.melds?.length, 4);

    for (const tile of view.river) {
      assert.equal(typeof tile.taken, "boolean");
      assert.ok(Number.isInteger(tile.face) && tile.face >= 0 && tile.face < 27);
      if (!tile.taken) expected[tile.face]++;
    }

    for (const group of view.melds) {
      for (const meld of group) {
        assert.equal(meld.kind, "pong", "本样本出现未约定的副露");
        assert.deepEqual(meld.faces, [0, 0, 0]);
        expected[0] += 3;
      }
    }

    const groups = panel.locator(".mj-count-row");
    const tabs = panel.locator(".mj-tabs button");
    const suits = [
      { name: "万", start: 0 },
      { name: "条", start: 18 },
      { name: "筒", start: 9 },
    ];

    assert.equal(await groups.count(), 3);
    assert.equal(await panel.locator(".mj-count-row b").count(), 27);
    assert.equal(await tabs.count(), 3);

    if (mobile) {
      assert.ok(await tabs.first().isVisible(), "390 宽未显示花色分页");
    } else {
      assert.equal(await tabs.first().isVisible(), false, "宽屏应直接展示三门");
      assert.equal(await panel.locator(".mj-count-row:visible").count(), 3);
    }

    for (const [index, suit] of suits.entries()) {
      if (mobile) {
        const tab = tabs.nth(index);
        assert.equal(await tab.innerText(), suit.name);
        await operate(tab);
        assert.equal(await tab.getAttribute("aria-pressed"), "true");
        assert.equal(await panel.locator(".mj-count-row:visible").count(), 1);
      }

      const row = groups.nth(index);
      await visible(row, `${suit.name}计数行不可见`);
      const digits = row.locator("b:visible");
      assert.equal(await digits.count(), 9);

      const values = (await digits.allTextContents()).map((value) => Number(value.trim()));
      assert.deepEqual(
        values,
        expected.slice(suit.start, suit.start + 9),
        `${suit.name}公开计数与当前投影不一致`,
      );

      for (let n = 0; n < 9; n++) {
        const label = `${n + 1}${suit.name} 已见 ${expected[suit.start + n]} 张`;
        assert.equal(await row.locator(`[aria-label="${label}"]`).count(), 1);
      }
    }

    await checkWrites();
    return expected;
  }

  async function checkReadOnly(view) {
    assert.equal(view.mine, null);
    assert.equal(view.stage, "turn");
    assert.equal(view.actor, 3);
    assert.deepEqual(view.batches, [{ kind: "discard", wins: [{ seat: 2 }] }]);

    assert.match(await status.innerText(), /仅查看公开牌桌/);
    assert.doesNotMatch(await status.innerText(), /对局结束/);
    assert.match(await table.locator(".m-seat.side-2").innerText(), /第 1 批胡/);

    // 要求节点卸载，不接受仅用 CSS 隐藏旧内容。
    for (const selector of [
      ".m-hand",
      ".m-exchange",
      ".m-bar .moves",
      ".sc-slots",
      ".v-shortcut",
      ".v-counter",
      ".mj-count",
      ".mj-count-row",
      ".mj-tabs",
    ]) {
      assert.equal(await table.locator(selector).count(), 0, `只读视角残留 ${selector}`);
    }

    assert.equal(await table.locator(".mj-rack").count(), 4);
    assert.equal(await table.locator('.m-area [aria-pressed="true"]').count(), 0);
    assert.doesNotMatch(await table.innerText(), /仅你可见|换牌记录|过胡限制中/);

    await operate(settings);
    await visible(table.locator(".v-settings"), "只读视角设置未打开");
    assert.equal(await counterSwitch.count(), 0, "只读视角仍可开启个人记牌器");

    if (mobile) {
      await operate(settings);
    } else {
      await page.keyboard.press("Escape");
      await table.locator(".v-settings").waitFor({ state: "detached" });
      assert.ok(await focused(settings), "键盘关闭设置后未恢复焦点");
    }

    assert.equal(await table.locator(".v-settings").count(), 0);
    await checkWrites();
  }

  try {
    // 从已完成换牌的定缺窗开始，不重跑动画专项。
    const declare = await display(2);
    assert.equal(declare.viewerSeat, 0);
    assert.equal(declare.direction, 1);
    assert.equal(declare.mine?.locked, null);
    assert.equal(declare.mine?.sent?.length, 3);
    assert.equal(declare.mine?.received?.length, 3);

    await visible(records, "定缺阶段缺少本人换牌记录");
    const summary = records.locator("summary");
    await operate(summary);
    assert.equal(await records.getAttribute("open"), "");
    assert.match(await records.innerText(), /给下家/);
    assert.match(await records.innerText(), /收到/);
    await operate(summary);
    assert.equal(await records.getAttribute("open"), null);

    const missing = button("缺万");
    await visible(missing, "缺万按钮缺失");
    assert.equal(await missing.getAttribute("aria-pressed"), "false");
    assert.ok(await button("确认").isDisabled(), "未选择定缺时允许确认");

    await operate(missing);
    assert.equal(await missing.getAttribute("aria-pressed"), "true");
    assert.equal(await moves.locator('[aria-pressed="true"]').count(), 1);
    await checkWrites();
    await shot("m2-missing-selected");

    await operate(button("确认缺万"));
    expectedWrites.push({
      gameId: declare.gameId,
      expectedVersion: declare.version,
      action: { kind: "missing", suit: 0 },
    });
    await checkWrites();
    assert.equal(await moves.count(), 0, "请求未决时仍允许重复确认");

    const locked = await display(3);
    assert.equal(locked.mine?.locked, 0);
    assert.equal(locked.version, declare.version);
    assert.equal(locked.missing, null);
    await checkLocked();

    const restored = await display(4);
    assert.equal(restored.mine?.locked, 0);
    assert.equal(restored.seconds, locked.seconds);
    assert.equal(restored.version, locked.version);
    await checkLocked();
    await shot("m2-missing-restored");

    const turn = await display(6);
    assert.equal(turn.viewerSeat, 0);
    assert.equal(turn.missing?.[0], 0);
    assert.equal(turn.actor, 0);
    assert.equal(await hand.count(), 14);
    assert.ok((await table.locator(".m-hand button:enabled").count()) > 0);
    await checkHandLayout(page, 14);
    assert.deepEqual(
      await hand
        .locator("svg")
        .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label"))),
      [
        "4筒",
        "1万",
        "3万",
        "4万",
        "4万",
        "4万",
        "5万",
        "5万",
        "5万",
        "9万",
        "9万",
        "9万",
        "9万",
        "5筒",
      ],
    );
    assert.ok(await hand.nth(1).evaluate((b) => b.classList.contains("mj-missing-start")));
    assert.ok(await hand.last().evaluate((b) => b.classList.contains("mj-drawn")));

    // 开关只改变本人展示，不改变选牌及意图。
    const playable = table.locator(".m-hand button:enabled").first();
    await operate(playable);
    assert.equal(await playable.getAttribute("aria-pressed"), "true");
    await openCounter();
    assert.equal(await playable.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await checkCounter(turn), Array(27).fill(0));

    // 再次选择取消。当前已有真实后续帧，不制造出牌成功回执。
    await operate(playable);
    assert.equal(await playable.getAttribute("aria-pressed"), "false");
    await checkWrites();

    const firstDiscard = await display(7);
    assert.equal(firstDiscard.stage, "response");
    assert.equal(await table.locator(".mj-dial time,.moves,.mj-drawn").count(), 0);
    assert.equal(await panel.count(), 1, "本人没有响应选择时不应打断记牌");
    assert.ok(await shortcut.isEnabled());
    await checkWrites();

    const pong = await display(8);
    assert.equal(pong.actor, 1);
    assert.deepEqual(pong.river, [{ seat: 0, face: 0, taken: true }]);
    assert.deepEqual(pong.melds?.[1], [{ kind: "pong", faces: [0, 0, 0] }]);
    const pongCounts = await checkCounter(pong);
    assert.equal(pongCounts[0], 3);
    assert.equal(
      pongCounts.reduce((a, b) => a + b, 0),
      3,
    );

    // 3 席对第二张弃牌可胡，可主动选择过。
    const response = await display(9);
    assert.equal(response.stage, "response");
    assert.equal(response.viewerSeat, 3);
    assert.deepEqual(response.mine?.responses, [{ kind: "pass" }, { kind: "win" }]);
    assert.equal(await panel.count(), 0);
    assert.equal(await shortcut.count(), 0, "换席后不能继承上一席的临时偏好");
    assert.ok(await button("胡").isEnabled());
    assert.ok(await table.locator(".mj-dial time").isVisible());

    await operate(button("过"));
    assert.equal(await button("过").getAttribute("aria-pressed"), "true");
    await checkWrites();
    await operate(button("确认过"));

    expectedWrites.push({
      gameId: response.gameId,
      expectedVersion: response.version,
      action: { kind: "respond", choice: { kind: "pass" } },
    });
    await checkWrites();
    assert.equal(await moves.count(), 0);

    const passLocked = await display(10);
    assert.deepEqual(passLocked.mine?.locked, { kind: "pass" });
    assert.equal(passLocked.version, response.version);
    await checkLocked();

    // 首胡后桌面继续。0 席仍有本人视图，能够重新展开公开计数。
    const continued = await display(11);
    assert.equal(continued.viewerSeat, 0);
    assert.equal(continued.stage, "turn");
    assert.equal(continued.actor, 3);
    assert.ok(continued.mine);
    assert.deepEqual(continued.batches, [{ kind: "discard", wins: [{ seat: 2 }] }]);

    await visible(records, "在局席换牌记录意外消失");
    assert.equal(await hand.count(), 13);
    assert.equal(await table.locator(".m-hand button:enabled").count(), 0);
    await openCounter();

    const continuedCounts = await checkCounter(continued);
    assert.equal(continuedCounts[0], 3);
    assert.equal(continuedCounts[12], 1);
    assert.equal(
      continuedCounts.reduce((a, b) => a + b, 0),
      4,
    );
    await shot("m2-blood-counter");

    // 同一公开版本切至真实已胡席，核对本人节点和展开面板一并撤销。
    const winner = await display(12);
    assert.equal(winner.viewerSeat, 2);
    assert.equal(winner.version, continued.version);
    await checkReadOnly(winner);
    await shot("m2-winner-readonly");

    // 再切普通旁观，不能因省略 viewerSeat 恢复默认席的个人权限。
    const observer = await display(13);
    assert.equal(observer.viewerSeat, undefined);
    assert.equal(observer.version, winner.version);
    await checkReadOnly(observer);

    // 回到同版本的授权在局席。样本没有持久化偏好命名空间，
    // 原视角的面板不得自动复现，重新开启后必须得到同一份公开计数。
    const returned = await display(11);
    assert.equal(returned.viewerSeat, 0);
    assert.ok(returned.mine);
    await visible(records, "重新授权后本人记录未重建");
    assert.equal(await records.getAttribute("open"), null);
    assert.equal(await hand.count(), 13);
    assert.equal(await panel.count(), 0);
    assert.equal(await shortcut.count(), 0);
    assert.equal(await table.locator('.m-hand button[aria-pressed="true"]').count(), 0);

    await openCounter();
    assert.deepEqual(await checkCounter(returned), continuedCounts);
    await shot("m2-counter-rebuilt");
    await checkWrites();
    assert.equal(expectedWrites.length, 2);
  } finally {
    await root?.dispose();
  }
}
