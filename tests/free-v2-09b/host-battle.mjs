// 仅供合成首局。四家换出的都是同面三张，收窗方向仍由原房间抽取。
// 庄缺万可自摸，席 1 摸一万必须打出，其余席无响应选项，席 2、3 依次摸九条自摸。
import { ok as need } from "node:assert/strict";
import { checkM2Host, M2Failure } from "./host-finish.mjs";

export function m2BattleDeal({ createWall, deal, faceOf, validateTiles }) {
  const stock = createWall(108);
  const slots = deal(stock, 0).hands;
  const order = [];
  function tile(face) {
    const index = stock.findIndex((id) => faceOf(id) === face);
    need(index >= 0);
    return stock.splice(index, 1)[0];
  }
  const patterns = ["11166677788899", "2223334445559", "1116667778889", "2223334445559"];
  for (const [seat, pattern] of patterns.entries()) {
    const base = seat < 2 ? 9 : 18;
    slots[seat].forEach((slot, i) => {
      order[slot] = tile(base + Number(pattern[i]) - 1);
    });
  }
  order.push(tile(0), tile(26), tile(26), ...stock);
  need(order.length === 108);
  validateTiles(order, 108);
  // 只反算测试随机输入，发牌、方向和全部裁决仍走公共引擎。
  const rest = createWall(108);
  let dealer = true;
  return {
    game: "m2",
    random(limit) {
      if (dealer) {
        need(limit === 4);
        dealer = false;
        return 0;
      }
      need(limit === rest.length && limit > 1);
      const index = rest.indexOf(order[limit - 1]);
      need(index >= 0);
      const last = rest.pop();
      if (index < rest.length) rest[index] = last;
      return index;
    },
  };
}

// 从开局观察到原房再开。只保留阶段标记与几何检查结果，不返回房间帧或牌面。
async function observeBoard(page) {
  const probe = await page.evaluateHandle(() => {
    const seen = new Set();
    const failures = new Set();
    function visible(node, hit = false) {
      if (!node?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const b = node.getBoundingClientRect();
      if (
        !b.width ||
        !b.height ||
        b.left < -1 ||
        b.top < -1 ||
        b.right > innerWidth + 1 ||
        b.bottom > innerHeight + 1
      )
        return false;
      return (
        !hit || node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
      );
    }
    function sample() {
      const board = document.querySelector(".club.playing .m-sichuan");
      const outcome = document.querySelector("main.waiting.outcome");
      if (outcome) {
        if (
          board ||
          document.querySelector(
            ".mj-public-effect,.mj-finish-effect,.sc-flow,.m-hand,.moves,.v-counter",
          )
        )
          failures.add("终局残留牌桌或动效");
        const summary = outcome.querySelector("p");
        const again = outcome.querySelector("button");
        if (
          summary?.textContent.trim() !== "胡牌获胜" ||
          !visible(summary, true) ||
          !visible(outcome.querySelector("h1"), true)
        )
          failures.add("本人结算被遮挡");
        if (again?.textContent.includes("再来一局") && !again.disabled && visible(again, true))
          seen.add("结算");
        if (again?.textContent.includes("等待其他玩家") && again.disabled && visible(again))
          seen.add("等待");
        return;
      }
      if (!board) {
        if (seen.has("首胡")) failures.add("续局或结算中断");
        return;
      }
      if (seen.has("等待") && board.dataset.stage === "exchange") {
        if (board.querySelector(".mj-finished,.sc-win,.mj-public-effect")) failures.add("跨局残留");
        else seen.add("再开");
        return;
      }
      const badge = board.querySelector(".mj-pos-0 .mj-finished");
      if (!badge && !seen.has("首胡")) return;
      if (!badge?.textContent.includes("第 1 批胡") || !visible(badge)) failures.add("首胡缺标记");
      if (board.querySelector(".m-hand,.moves,.m-exchange,.v-shortcut,.v-counter,[data-move]"))
        failures.add("只读席有操作");
      if (board.querySelector(".side-1.current")) seen.add("首胡");
      if (board.dataset.stage === "response") seen.add("他席弃牌");
      if (board.querySelector(".side-2.current")) seen.add("他席实摸");
      if (
        board.querySelector(".side-3.current") &&
        board.querySelector(".side-2 .mj-finished")?.textContent.includes("第 2 批胡")
      )
        seen.add("次胡");
      const pulse = board.querySelector(".mj-public-effect .table-art");
      const flow = board.querySelector(".sc-flow");
      if (visible(pulse)) {
        if (
          !flow ||
          [flow, pulse, ...pulse.children].some(
            (el) => getComputedStyle(el).pointerEvents !== "none",
          )
        )
          failures.add("动效拦截");
        if (flow?.dataset.win === "0") seen.add("首胡动效");
        if (flow?.dataset.win === "2") seen.add("次胡动效");
      }
    }
    const observer = new MutationObserver(sample);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      sample();
      return { seen: [...seen], failures: [...failures] };
    };
  });
  return async () => {
    try {
      const { seen, failures } = await probe.evaluate((end) => end());
      const missing = [
        "首胡",
        "首胡动效",
        "他席弃牌",
        "他席实摸",
        "次胡",
        "次胡动效",
        "结算",
        "等待",
        "再开",
      ].filter((name) => !seen.includes(name));
      if (failures.length || missing.length) {
        console.error("四川麻将观测异常", { failures, missing });
        throw Error("续局至结算页面未通过");
      }
    } finally {
      await probe.dispose();
    }
  };
}

export function checkBattleResult(stats) {
  need(stats.hostActs === 3 && stats.hostReadOnly === 4 && stats.readOnly === 5);
  need(stats.discards === 1 && stats.responses === 0 && stats.wins === 3);
  need(stats.restarted && stats.result === "血战结束");
}

if (import.meta.main) {
  try {
    need(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withFreeWeb } = await import("../free-v2-00/web.mjs");
    const { withFour } = await import("../free-v2-01/fixture-four.mjs");
    const { roomUpgrade } = await import("../y03/socket-proxy.mjs");
    const mj = await import("@odysseia/mahjong");
    const stats = await withFreeWeb("four", (loopback) =>
      withFour((host) => checkM2Host(host, { narrow: true, observeBoard }), {
        loopback,
        roomUpgrade,
        mahjongDeal: m2BattleDeal(mj),
      }),
    );
    checkBattleResult(stats);
    console.log("四川麻将横屏首胡后只读、他席续局、本人结算与原房再开通过", stats);
  } catch (error) {
    console.error(
      "四川麻将横屏首胡至结算专项未通过",
      error instanceof M2Failure ? error.message : "装配、回收或结果核对",
    );
    process.exitCode = 1;
  }
}
