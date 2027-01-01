import assert from "node:assert/strict";
import { x1Frames } from "./state-x1.ts";

const names = {
  red: { K: "帅", A: "仕", E: "相", H: "马", R: "车", C: "炮", P: "兵" },
  black: { K: "将", A: "士", E: "象", H: "马", R: "车", C: "炮", P: "卒" },
};

function authorized(view, from, to) {
  const move = view.legal?.find((m) => m.from === from && m.to === to);
  assert.ok(move, `当前引擎投影未授权 ${from} → ${to}`);
  return { type: "move", from: move.from, to: move.to };
}

function expectedPoint(view, position) {
  const flipped = view.seat !== undefined && view.seat !== view.red;
  const row = Math.floor(position / 9);
  const column = position % 9;
  const x = flipped ? 8 - column : column;
  const y = flipped ? row : 9 - row;
  const label = `${String.fromCharCode(97 + x)}${y}`;
  const piece = view.board[y * 9 + x];
  const glyph = piece ? names[piece.color][piece.kind] : "空位";
  return { label, piece, glyph };
}

async function activate(page, locator, mobile) {
  assert.equal(await locator.count(), 1, "操作目标必须唯一");
  assert.ok(await locator.isVisible(), "操作目标不可见");
  assert.ok(await locator.isEnabled(), "操作目标未获授权");

  if (mobile) {
    await locator.tap();
    return;
  }

  // 桌面使用真实键盘导航。触屏不要求保留键盘焦点。
  for (let i = 0; i < 110; i++) {
    if (await locator.evaluate((el) => el === document.activeElement)) {
      await page.keyboard.press("Enter");
      return;
    }
    await page.keyboard.press("Tab");
  }

  assert.fail("键盘顺序导航未到达获准操作目标");
}

// 仅从页面读取已渲染的 SVG 和交点，不向浏览器传入引擎或状态。
async function inspectGrid(grid) {
  return grid.evaluate((element) => {
    const board = element.closest(".xv-board");
    if (!board) throw new Error("缺少木棋盘容器");
    const carving = board.querySelector(".xv-carving");
    if (!carving) throw new Error("缺少木棋矢量母版");

    const ids = [...carving.querySelectorAll("[id]")].map((el) => el.id);
    const idCounts = new Map();
    for (const el of document.querySelectorAll("[id]")) {
      idCounts.set(el.id, (idCounts.get(el.id) ?? 0) + 1);
    }

    const broken = [];
    const checkReference = (id) => {
      const definition = document.getElementById(id);
      if (!id || idCounts.get(id) !== 1 || !definition || !carving.contains(definition)) {
        broken.push(id || "空引用");
      }
    };

    for (const use of board.querySelectorAll("svg use")) {
      const href = use.getAttribute("href");
      if (!href?.startsWith("#")) {
        broken.push("非本地引用");
        continue;
      }
      checkReference(href.slice(1));
    }

    for (const el of carving.querySelectorAll("[fill]")) {
      const value = el.getAttribute("fill");
      const match = /^url\(#([^)]+)\)$/.exec(value ?? "");
      if (match) checkReference(match[1]);
    }

    const cells = [...element.querySelectorAll("button")].map((button) => {
      const use = button.querySelector(".xv-man svg use");
      const box = use?.getBBox();
      const rect = button.getBoundingClientRect();
      const center = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );

      return {
        name: button.getAttribute("aria-label"),
        pressed: button.getAttribute("aria-pressed"),
        disabled: button.disabled,
        target: button.classList.contains("target"),
        capture: button.classList.contains("xv-eat"),
        origin: button.classList.contains("origin"),
        previousStart: button.classList.contains("xv-start"),
        previousEnd: button.classList.contains("xv-end"),
        color: button.classList.contains("red")
          ? "red"
          : button.classList.contains("black")
            ? "black"
            : null,
        href: use?.getAttribute("href") ?? null,
        painted: !!box && box.width > 0 && box.height > 0,
        inside:
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left >= -1 &&
          rect.top >= -1 &&
          rect.right <= innerWidth + 1 &&
          rect.bottom <= innerHeight + 1,
        reachable: !!center && button.contains(center),
      };
    });

    return {
      ids,
      duplicateIds: ids.filter((id) => idCounts.get(id) !== 1),
      broken,
      cells,
    };
  });
}

async function verifyGrid(grid, view, selected = "") {
  const data = await inspectGrid(grid);
  const { cells, ids } = data;

  assert.equal(cells.length, 90, "棋盘交点数错误");
  assert.equal(new Set(ids).size, ids.length, "木棋矢量母版存在重复标识");
  assert.deepEqual(data.duplicateIds, [], "木棋标识与当前页面其他元素冲突");
  assert.deepEqual(data.broken, [], "木棋存在失效或越界的 SVG 引用");

  const disc = ids.find((id) => id.endsWith("-disc"));
  assert.ok(disc, "缺少木棋实体母版");
  assert.match(disc, /^wood-.+-disc$/, "缺少真实组件生成的 SVG 标识");
  const prefix = disc.slice(0, -"disc".length);

  const spectator = view.seat === undefined;
  if (spectator) {
    assert.equal(view.legal, undefined);
    assert.equal(view.pending, undefined);
  } else {
    assert.ok(Array.isArray(view.legal), "本人帧缺少引擎授权走法");
  }

  const legal = spectator ? [] : view.legal;
  const origins = new Set(legal.map((m) => m.from));
  const targets = new Set(legal.filter((m) => m.from === selected).map((m) => m.to));
  const last = view.line.at(-1);

  for (const [position, cell] of cells.entries()) {
    const { label, piece, glyph } = expectedPoint(view, position);
    const target = targets.has(label);
    const enabled = origins.has(label) || target;

    assert.equal(cell.name, `${label} ${glyph}`, `位置 ${position} 坐标或棋子不符`);
    assert.equal(cell.color, piece?.color ?? null, `${label} 棋子颜色错误`);
    assert.equal(cell.pressed, String(label === selected), `${label} 按压状态错误`);
    assert.equal(cell.origin, label === selected, `${label} 残留旧选点`);
    assert.equal(cell.target, target, `${label} 合法落点不符`);
    assert.equal(cell.capture, target && !!piece, `${label} 可吃标记错误`);
    assert.equal(cell.disabled, !enabled, `${label} 实际禁用状态错误`);
    assert.equal(cell.previousStart, label === last?.from, `${label} 上手起点错误`);
    assert.equal(cell.previousEnd, label === last?.to, `${label} 上手终点错误`);
    assert.ok(cell.inside, `${label} 超出可视范围`);

    if (enabled) assert.ok(cell.reachable, `${label} 的点击中心被遮挡`);

    if (piece) {
      assert.equal(cell.href, `#${prefix}${glyph}`, `${label} 引用错误的棋子字形`);
      assert.ok(cell.painted, `${label} 的 SVG 实体没有有效几何尺寸`);
    } else {
      assert.equal(cell.href, null, `${label} 空位残留棋子实体`);
    }
  }

  return { cells, prefix };
}

async function verifyControls(table, view) {
  const moves = table.locator(".x-panel .moves");
  const control = (name) => moves.getByRole("button", { name, exact: true });

  if (view.seat === undefined) {
    assert.equal(await moves.count(), 0, "观战帧出现操作区");
    assert.equal(await table.locator(".x-table button:enabled").count(), 0);
    assert.equal(await table.getByRole("status").innerText(), "公开观战");
    return;
  }

  if (view.pending) {
    assert.equal(view.pending.kind, "undo");
    assert.equal(typeof view.now, "number");
    const seconds = Math.ceil((view.pending.expires - view.now) / 1000);
    assert.ok(seconds > 0, "实际待答帧已过期");
    assert.equal(await moves.locator("span").innerText(), `对方申请悔棋 · ${seconds} 秒`);
    for (const name of ["同意", "拒绝"]) {
      assert.ok(await control(name).isVisible(), `待答时缺少${name}按钮`);
      assert.ok(await control(name).isEnabled(), `有效待答帧的${name}按钮不可用`);
    }
    assert.equal(await control("认输").count(), 0, "不得补造认输资格");
    return;
  }

  for (const name of ["悔棋", "求和", "认输"]) {
    assert.ok(await control(name).isVisible(), `缺少${name}按钮`);
    assert.ok(await control(name).isDisabled(), `${name}未授权却可操作`);
  }
}

async function verifyRing(locator) {
  const ring = await locator.evaluate((button) => {
    const style = getComputedStyle(button, "::after");
    const rect = button.getBoundingClientRect();
    return {
      animation: style.animationName,
      border: Number.parseFloat(style.borderTopWidth),
      width: Number.parseFloat(style.width),
      cellWidth: rect.width,
      opacity: Number.parseFloat(style.opacity),
      pointerEvents: style.pointerEvents,
    };
  });

  assert.equal(ring.animation, "none", "可吃环不应经过淡入");
  assert.ok(ring.border >= 2, "可吃环边线过细");
  assert.ok(ring.width >= ring.cellWidth * 0.95, "可吃环缩入棋子字面");
  assert.equal(ring.opacity, 1);
  assert.equal(ring.pointerEvents, "none", "可吃环不应截获操作");
}

export async function check({ page, mobile, show, writes, shot }) {
  const [opening, black, restored, spectator, next] = x1Frames();
  assert.ok(opening && black && restored && spectator && next, "X1 五帧不完整");

  const redMove = authorized(opening, "h2", "e2");
  const blackMove = authorized(restored, "h9", "g7");
  authorized(opening, "h2", "h9");
  assert.deepEqual(black, restored, "快照恢复前后本人帧不一致");

  const table = page.locator(".surface.xv2");
  const grid = table.locator(".x-grid");
  const cell = (name) => grid.getByRole("button", { name, exact: true });
  const operate = (name) => activate(page, cell(name), mobile);
  const expected = [];

  assert.deepEqual(await writes(), [], "独立上下文开始前已有提交");
  await show(opening);
  await grid.waitFor({ state: "visible" });

  const originalGrid = await grid.elementHandle();
  assert.ok(originalGrid, "无法获取首次挂载的棋盘");

  try {
    const initial = await verifyGrid(grid, opening);
    const prefix = initial.prefix;

    async function update(view) {
      await show(view);
      await grid.waitFor({ state: "visible" });

      assert.ok(
        await grid.evaluate((current, original) => current === original, originalGrid),
        "切帧重新挂载了棋盘，未覆盖同实例状态转换",
      );

      const inspected = await verifyGrid(grid, view);
      assert.equal(inspected.prefix, prefix, "同实例切帧更换了 SVG 标识");
      await verifyControls(table, view);
      assert.deepEqual(await writes(), expected, "切帧或旧选点导致非预期提交");
      return inspected.cells;
    }

    // 第一帧，真实红炮授权落点与可吃环。
    assert.equal(opening.seat, opening.red);
    assert.equal(initial.cells[70].name, "h2 炮");
    assert.equal(initial.cells[67].name, "e2 空位");
    await verifyControls(table, opening);
    await shot("x1-opening");

    await operate("h2 炮");
    const selected = await verifyGrid(grid, opening, "h2");
    assert.equal(
      selected.cells.filter((c) => c.target).length,
      opening.legal.filter((m) => m.from === "h2").length,
    );
    assert.equal(selected.cells[7].name, "h9 马");
    assert.ok(selected.cells[7].capture);
    assert.ok(await cell("h9 马").isEnabled());
    assert.ok(await cell("h7 炮").isDisabled());
    await verifyRing(cell("h9 马"));
    assert.deepEqual(await writes(), [], "仅选炮不应提交动作");
    await shot("x1-cannon");

    // 走真实主线，未收到后续权威状态时控件应锁定。
    await operate("e2 空位");
    expected.push(redMove);
    assert.deepEqual(await writes(), expected, "红炮提交内容或次数错误");
    assert.equal(await grid.locator("button:enabled").count(), 0);
    assert.equal(await grid.locator(".origin,.target").count(), 0);

    // 第二帧，黑方待答。实际授权允许黑马继续行棋。
    const blackCells = await update(black);
    assert.notEqual(black.seat, black.red);
    assert.equal(blackCells[70].name, "b7 炮");
    assert.equal(blackCells[67].name, "e7 空位");
    assert.equal(blackCells[82].name, "h9 马");
    assert.equal(blackCells[65].name, "g7 空位");
    assert.ok(blackCells[67].disabled, "红炮旧落点在翻面后错误启用");
    assert.equal(await table.locator(".xv-bottom .v-role").innerText(), "黑方 · 我");
    assert.equal(await table.locator(".xv-bottom time").innerText(), "09:58");
    assert.equal(await table.locator(".xv-top time").innerText(), "09:57");
    await shot("x1-black-request");

    // 第三帧，同刻快照还原，不应刷新棋钟或产生提交。
    await update(restored);
    assert.equal(await table.locator(".xv-bottom time").innerText(), "09:58");
    await operate("h9 马");
    await verifyGrid(grid, restored, "h9");
    assert.ok(await cell("g7 空位").isEnabled());
    assert.deepEqual(await writes(), expected, "仅选黑马不应自动答复申请");
    await shot("x1-black-restored");

    // 第四帧，保留选马现场切换为真实公开投影。
    const publicCells = await update(spectator);
    assert.equal(publicCells[7].name, "h9 马");
    assert.equal(publicCells[82].name, "b0 马");
    assert.ok(publicCells.every((c) => c.disabled));
    assert.equal(await table.getByText("同意", { exact: true }).count(), 0);
    assert.equal(await table.getByText("拒绝", { exact: true }).count(), 0);
    assert.equal(await table.getByText(/对方申请悔棋/).count(), 0);
    assert.equal(await table.locator(".xv-bottom .v-role").innerText(), "红方");
    await shot("x1-spectator");

    // 再使用同一份恢复帧，无新回执、无新请求。必须重新选马。
    const returned = await update(restored);
    assert.equal(returned[65].name, "g7 空位");
    assert.ok(returned[65].disabled, "观战前选择被错误恢复");

    if (mobile) {
      // 被禁用的原生按钮不能用 locator.tap 强行操作。
      // 直接触碰旧落点的屏幕中心，验证真实触控不会产生提交。
      const box = await cell("g7 空位").boundingBox();
      assert.ok(box, "无法定位旧落点");
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      assert.deepEqual(await writes(), expected, "触碰旧落点导致误提交");
      assert.equal(await grid.locator(".origin,.target").count(), 0);
    } else {
      assert.equal(await cell("g7 空位").isDisabled(), true);
      assert.equal(
        await cell("g7 空位").evaluate((el) => el === document.activeElement),
        false,
        "禁用的旧落点仍持有键盘焦点",
      );
    }

    await operate("h9 马");
    await verifyGrid(grid, restored, "h9");
    await operate("g7 空位");
    expected.push(blackMove);
    assert.deepEqual(await writes(), expected, "黑马提交坐标、次序或次数错误");
    assert.equal(await grid.locator("button:enabled").count(), 0);
    assert.equal(await grid.locator(".origin,.target").count(), 0);

    // 第五帧，黑方新着取消旧请求，红方恢复行棋权。
    const finalCells = await update(next);
    assert.equal(next.seat, next.red);
    assert.equal(next.pending, null);
    assert.deepEqual(next.line.at(-1), { from: "h9", to: "g7" });
    assert.equal(finalCells[7].name, "h9 空位");
    assert.ok(finalCells[7].previousStart);
    assert.equal(finalCells[24].name, "g7 马");
    assert.ok(finalCells[24].previousEnd);
    assert.equal(finalCells[82].name, "b0 马");
    assert.equal(finalCells[65].name, "c2 空位");
    assert.equal(await table.locator(".xv-bottom .v-role").innerText(), "红方 · 我");
    assert.equal(await table.locator(".xv-bottom time").innerText(), "09:56");
    assert.equal(await table.locator(".xv-top time").innerText(), "10:02");
    assert.equal(
      await table
        .locator(".xv-message small")
        .innerText()
        .then((s) => s.includes("h9 → g7")),
      true,
    );
    assert.deepEqual(await writes(), [redMove, blackMove]);
    await shot("x1-last-move");
  } finally {
    await originalGrid.dispose();
  }
}
