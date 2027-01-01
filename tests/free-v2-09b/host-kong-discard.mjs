// NODE_ENV=test，默认用鼠标，--touch 仅在房主牌桌模拟横屏触控。开局牌序取自 state-m2-battle.client.ts。
// 与浏览器里的时钟共用本机时间。仅在初次开局使用，换牌方向、计时及裁决不改。
import { ok as need } from "node:assert/strict";
import { isDeepStrictEqual as same } from "node:util";
import { monitor } from "./check-swap-recovery.mjs";
import { hit, hitPoint } from "./continue.mjs";
import { dealerControls, openDealer } from "./host-winner.mjs";

export function kongDeal() {
  let next = 109;
  const swaps = new Map([
    [107, 56],
    [69, 39],
    [68, 7],
    [65, 35],
    [64, 3],
    [61, 43],
    [60, 11],
    [58, 27],
    [57, 23],
  ]);
  return {
    game: "m2",
    random(limit) {
      if (next === 109) {
        need(limit === 4);
        next--;
        return 0;
      }
      need(limit === next && limit >= 2);
      next--;
      return swaps.get(next) ?? next;
    },
  };
}

const visible = (node) => node.waitFor({ state: "visible", timeout: 4000 });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const board = ".club.playing .m-sichuan";

// 只看公开动效层。题字节点在画布显示时仍留在 DOM，不能单凭文字断言已经绘制。
async function observe(page, touch) {
  const options = { selector: board, touch };
  const handle = await page.evaluateHandle(({ selector, touch }) => {
    const state = { valid: true, count: 0, first: null, painted: false, ended: false };
    let touches = 0;
    function pointer(event) {
      if (event.isTrusted && event.pointerType === "touch" && event.target.closest(selector))
        touches++;
      else state.valid = false;
    }
    if (touch) document.addEventListener("pointerdown", pointer, true);
    let current, pending;
    function sample() {
      const root = document.querySelector(selector);
      if (!root) {
        state.valid = false;
        return;
      }
      const layer = root.querySelector(".mj-public-effect .table-art");
      const shown = layer?.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const title = layer?.querySelector("strong")?.textContent;
      const win = root.querySelector(".sc-flow")?.dataset.win;
      const badge = root.querySelector(".side-2 .mj-finished");
      const confirmed =
        root.dataset.stage === "turn" &&
        root.querySelector(".side-3.current") &&
        badge?.textContent.includes("第 1 批胡");
      if (win !== undefined && (win !== "2" || !confirmed)) state.valid = false;
      if (!shown || title !== "杠上炮") {
        if (shown && (title !== "暗杠" || state.count)) state.valid = false;
        if (current) state.ended = true;
        current = null;
        return;
      }
      if (!confirmed) state.valid = false;
      if (current !== layer) {
        state.count++;
        state.first ??= Date.now();
        if (win !== "2" || !root.querySelector(".sc-win")) state.valid = false;
        current = layer;
      }
      if (state.painted) return;
      const canvas = layer.querySelector("canvas");
      if (!canvas?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return;
      const rect = canvas.getBoundingClientRect();
      if (
        !rect.width ||
        !rect.height ||
        rect.left < -1 ||
        rect.top < -1 ||
        rect.right > innerWidth + 1 ||
        rect.bottom > innerHeight + 1 ||
        [layer, canvas, layer.parentElement].some(
          (n) => getComputedStyle(n).pointerEvents !== "none",
        )
      )
        state.valid = false;
      const { width, height } = canvas;
      const pixels = canvas.getContext("2d").getImageData(0, 0, width, height).data;
      state.painted = pixels.some((n, i) => i % 4 === 3 && n > 0);
      // 第一帧可能正好为进度 0。画布随后只重绘像素，未必再次触发 DOM 变化。
      if (!state.painted && pending === undefined) {
        pending = requestAnimationFrame(() => {
          pending = undefined;
          sample();
        });
      }
    }
    const observer = new MutationObserver(sample);
    observer.observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
    sample();
    return (stop) => {
      if (stop) {
        if (touch) document.removeEventListener("pointerdown", pointer, true);
        observer.disconnect();
        if (pending !== undefined) cancelAnimationFrame(pending);
      } else sample();
      return { ...state, touches };
    };
  }, options);
  return {
    read: () => handle.evaluate((sample) => sample(false)),
    async close() {
      try {
        await handle.evaluate((sample) => sample(true));
      } finally {
        await handle.dispose();
      }
    },
  };
}

// checkHost 使用桌面 Chrome。仅本局牌桌启用单指模拟，不让自动滚动掩盖越界。
async function withInput(page, touch, run) {
  if (!touch) return run((node) => hit(node, false));
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await page.waitForFunction(() => innerWidth === 844 && innerHeight === 390);
    return await run(async (node) => {
      const element = await node.elementHandle({ timeout: 3000 });
      try {
        await element.waitForElementState("stable", { timeout: 3000 });
      } finally {
        await element.dispose();
      }
      const select = (await node.getAttribute("aria-pressed")) === "false";
      const point = await hitPoint(node);
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      if (select) await visible(node.and(page.locator('[aria-pressed="true"]')));
    });
  } finally {
    await session.detach();
  }
}

function controls(page, probe, press) {
  const initial = dealerControls(page, press);
  const root = page.locator(board);
  const active = root.locator(".mj-public-effect .table-art");
  return {
    ...initial,
    async play(kind, unchanged) {
      if (kind === "swap" || kind === "missing") return initial.play(kind, unchanged);
      if (kind === "discard") await visible(root.locator(".side-0 .mj-melds"));
      const [name, caption] = {
        concealedKong: ["暗杠5万 1", "确认暗杠5万"],
        // 换入的三张万牌排回主手，五筒原为第七个实体，现显示在第八张。
        discard: ["8 · 5筒", "确认打5筒"],
        respond: ["过", "确认过"],
      }[kind];
      const pick = button(root, name);
      await press(pick);
      need((await pick.getAttribute("aria-pressed")) === "true");
      unchanged();
      await press(button(root, caption));
    },
    async before() {
      await visible(root.locator(".side-0 .mj-latest"));
      const state = await probe.read();
      need(state.valid && !state.count && !(await root.locator(".mj-finished,.sc-win").count()));
    },
    async after(deadline) {
      await visible(root.locator(".side-3.current"));
      await visible(root.locator(".side-2 .mj-finished"));
      await active.waitFor({ state: "hidden", timeout: 3000 });
      await root.locator(".sc-win").waitFor({ state: "detached", timeout: 3000 });
      await this.verify(deadline);
    },
    async verify(deadline) {
      const state = await probe.read();
      need(
        state.valid && state.count === 1 && state.painted && state.ended && state.first >= deadline,
      );
      return state.count;
    },
    async next() {
      await visible(root.locator(".side-0.current"));
      await visible(root.locator(".m-hand .mj-drawn:enabled"));
      need(!(await page.locator(".club [role=alert],.mj-rejected,dialog[open]").count()));
    },
  };
}

export async function kongSegment(ctx, wire, events, ui, step) {
  const table = await openDealer(ctx, wire, events, ui, step, { version: 6, seat: 2 });
  const { issue, respond, closeWindow, settled } = table;
  const view = (i = 0) => table.rooms[i].frame.view;
  function move(i, kind, tile) {
    const action = view(i).mine.actions.find(
      (a) => a.kind === kind && (tile === undefined || a.tile === tile),
    );
    need(action);
    return issue(i, action);
  }

  step("房主暗杠、尾补与原手五筒");
  need(view().remaining === 55);
  await move(0, "concealedKong", 16);
  need(same(view().melds[0], [{ kind: "concealedKong" }]) && view().remaining === 54);
  need(view().mine.drawn === 56 && view().mine.hand.concealed[6] === 52);
  await move(0, "discard", 52);
  need(same(view().offer, { kind: "discard", source: 0, face: 13 }));
  need(view(3).mine.responses.length === 0);

  step("两家可胡，裁决前不播");
  need([1, 2].every((i) => view(i).mine.responses.some((c) => c.kind === "win")));
  await respond(2, "win");
  await ui.before();
  settled();
  await respond(1, "pass");
  const deadline = await closeWindow(6, "turn", 3);

  step("单响后收起杠上炮，席三继续摸打");
  need(view().remaining === 53 && Number.isInteger(view(3).mine.drawn));
  await ui.after(deadline);
  // 换牌方向任意时，席三的摸牌五筒都能让房主实测过胡。
  await move(3, "discard", 53);
  need(view(0).mine.responses.some((c) => c.kind === "win"));
  await respond(0, "pass");
  await respond(1, "pass");
  await closeWindow(8, "turn", 0);
  step("房主过后再摸，前批不重播");
  need(view().remaining === 52 && Number.isInteger(view().mine.drawn) && table.host === 5);
  await ui.next();
  const cues = await ui.verify(deadline);
  need(cues === 1);
  settled();
  return { hostActs: table.host, version: view().version, direction: view().direction, cues };
}

class KongFailure extends Error {}
export async function checkKong(host, { touch = false } = {}) {
  need(process.env.NODE_ENV === "test" && typeof touch === "boolean");
  const { checkHost, hostStep } = await import("../free-v2-01/check-host.mjs");
  const { roomEvents } = await import("@odysseia/core/room");
  const { site } = await import("../phase1/loopback.mjs");
  const wire = monitor(site, roomEvents);
  let stage, result;
  try {
    const count = await checkHost(host, "m2", {
      observe: wire.observe,
      async play(ctx) {
        stage = "横屏房主首窗";
        await ctx.page.setViewportSize({ width: 844, height: 390 });
        await ctx.page.emulateMedia({ reducedMotion: "no-preference" });
        const probe = await observe(ctx.page, touch);
        try {
          const step = (label) => {
            stage = label;
          };
          result = await withInput(ctx.page, touch, (press) =>
            kongSegment(ctx, wire, roomEvents, controls(ctx.page, probe, press), step),
          );
          if (touch) {
            stage = "房主五笔操作的触控来源";
            const { valid, touches } = await probe.read();
            // 换三张点四次，定缺、暗杠、弃牌、过各点两次。
            need(valid && touches === 12);
            result = { ...result, touches };
          }
        } finally {
          await probe.close();
        }
      },
    });
    need(count === 4 && result?.version === 8);
    return result;
  } catch (error) {
    throw new KongFailure(stage ?? hostStep(error) ?? "单页装配");
  }
}

if (import.meta.main) {
  try {
    const touch = process.argv[2] === "--touch";
    need(process.env.NODE_ENV === "test" && process.argv.length === (touch ? 3 : 2));
    const { withFreeWeb } = await import("../free-v2-00/web.mjs");
    const { withFour } = await import("../free-v2-01/fixture-four.mjs");
    const { roomUpgrade } = await import("../y03/socket-proxy.mjs");
    const result = await withFreeWeb("four", (loopback) =>
      withFour((host) => checkKong(host, { touch }), {
        loopback,
        roomUpgrade,
        mahjongDeal: kongDeal(),
      }),
    );
    console.log("四川麻将横屏杠上炮与下一窗续行通过", result);
  } catch (error) {
    console.error(
      "四川麻将杠上炮专项未通过",
      error instanceof KongFailure ? error.message : "装配、回收或结果核对",
    );
    process.exitCode = 1;
  }
}
