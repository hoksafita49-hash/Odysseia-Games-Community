import { expect, it } from "vitest";
import { type Match, startMatch, stepMatch } from "../src/mystery/match.js";
import { messages, view } from "../src/mystery/messages.js";
import { emptyRecords } from "../src/mystery/records.js";
import { soloResult, soloTutorial } from "../src/mystery/solo.js";
import type { Room, State } from "../src/mystery/store.js";
import { turnDisplay } from "../src/mystery/turn-display.js";

const now = 2000000000000;
const zero = () => 0;
let serial = 0;
function setup(game: Match["game"]): Room & { match: Match } {
  const players = game === "pressure" ? ["41", "42", "43", "44"] : ["41", "42"];
  const match = startMatch(game, players, now, {}, zero);
  return {
    id: String(500 + serial++),
    game,
    players,
    until: match.deadline,
    match,
    channelType: 11,
    revision: 2,
    info: "",
    messages: [],
  };
}
function play(room: ReturnType<typeof setup>, user: string, action: string) {
  const before = room.match;
  const n = stepMatch(before, user, action, action === "timeout" ? before.deadline : now + 1, zero);
  expect(n.ok).toBe(true);
  room.match = n.state;
  if (n.private && n.state.text === before.text) return n.private;
  room.match.display = turnDisplay(before, n.state, action);
  room.revision++;
  room.until = n.state.deadline;
  return n.private;
}
it("单人普通消息与特签共用单条结果，选择时长直接换算解除时间", () => {
  for (const min of [5, 11, 14, 25, 34, 60]) {
    const body = soloResult("41", min, now + min * 60000);
    if (min === 60) expect(body.embeds?.[0]?.title).toContain("一小时");
    else expect(body).not.toHaveProperty("embeds");
    expect(body.content).toContain(min + " 分钟");
    expect(body.content).toContain("<t:" + (now / 1000 + min * 60) + ":R>");
    expect(body.allowed_mentions.parse).toEqual([]);
  }
  const card = soloResult("41", 5, now, "**桃子**");
  expect(card.content).toContain("\\*\\*桃子\\*\\*");
  expect(card.content).not.toMatch(/电脑端|手机端/);
  const special = soloResult("46", 5, now, "✨小猫", "908");
  expect(special.embeds).toHaveLength(1);
  expect(special.embeds?.[0]?.description).toContain("✨小猫");
  expect(special.allowed_mentions.parse).toEqual([]);
  expect(soloResult("46", 5, now, "✨小猫", "908")).toEqual(special);
  expect(soloTutorial).toContain("手机端");
  expect(soloTutorial).toContain("电脑端");
});
it("手势揭晓前不能通过消息或彩蛋得知对手出拳，超时时也不公布另一人的手势", () => {
  const r = setup("duel");
  const board = view(r);
  play(r, "41", "paper");
  expect(view(r)).toEqual(board);
  play(r, "", "timeout");
  expect(r.match.display?.report).toContain("超时");
  expect(r.match.display?.report).not.toContain("布");
  expect(r.match.display?.event).toBe("timeout");
});
it("最后一轮单独判定胜负，不把领先、扳平、再胜误报为零封", () => {
  const r = setup("duel");
  for (const [a, b] of [
    ["rock", "scissors"],
    ["scissors", "rock"],
    ["paper", "rock"],
  ] as const) {
    play(r, "41", a);
    play(r, "42", b);
  }
  expect(r.match.display?.event).toBe("end");
  const card = view(r);
  expect(card.embeds[0]?.fields[0]?.value).toContain("2 : 1");
  expect(card.components[0]?.components.map((b) => b.style)).toEqual([4, 1]);
  expect(view(structuredClone(r))).toEqual(card);
  r.result = "<@42> 禁言 180 秒。";
  r.revision++;
  expect(view(r).components).toEqual([]);
});
it("恶魔轮盘仅公开总量，翻转后遮蔽弹量与概率。私人道具效果返回给操作者", () => {
  const r = setup("devil");
  const d = r.match.devil;
  if (!d?.seats["41"]) throw Error();
  d.shells = [true, false, true, false, false];
  d.seats["41"].inventory = ["magnifier", "inverter", "phone", "phone"];
  r.match.buttons.push({ id: "magnifier", label: "放大镜" });
  const other = structuredClone(r);
  if (!other.match.devil) throw Error();
  other.match.devil.shells = [false, true, true, false, false];
  expect(play(r, "41", "magnifier")).toContain("当前：实弹");
  expect(play(other, "41", "magnifier")).toContain("当前：空弹");
  expect(view(r)).toEqual(view(other));
  expect(JSON.stringify(view(r))).toContain("手机 ×2");
  play(r, "41", "inverter");
  play(other, "41", "inverter");
  expect(view(r)).toEqual(view(other));
  const fields = JSON.stringify(view(r).embeds[0]?.fields);
  expect(fields).toContain("暂时隐藏");
  expect(fields).not.toMatch(/%|当前：|[0-9] 发/);
  expect(r.match.display?.replace).toBe(true);
});
it("加压轮盘只展示确已公开的格子，未知位置互换不影响输出，旋转后不沿用历史", () => {
  const r = setup("pressure");
  const p = r.match.pressure;
  if (!p) throw Error();
  p.gun = ["blank", "live", "blank", "blank", "blank", "blank"];
  const other = structuredClone(r);
  if (!other.match.pressure) throw Error();
  other.match.pressure.gun = ["blank", "blank", "blank", "dud", "blank", "blank"];
  play(r, p.turn, "fire");
  play(other, p.turn, "fire");
  expect(view(r)).toEqual(view(other));
  expect(view(r).embeds[0]?.fields[0]?.name).toContain("空　[?]");
  expect(JSON.stringify(view(r))).not.toContain("%");
  play(r, p.turn, "load");
  expect(r.match.display?.fired).toEqual([]);
  const q = r.match.pressure;
  if (!q) throw Error();
  q.gun = ["blank", "blank", "blank", "blank", "live", "dud"];
  play(r, q.turn, "fire");
  play(r, q.turn, "riposte");
  const controls = view(r).components.flatMap((row) =>
    row.components.map((b) => b.custom_id.split(":").at(-1)),
  );
  expect(controls).toEqual(["fire", "gameinfo"]);
});
it("和局投票尚未结束时不显示投票人或已投人数", () => {
  const r = setup("pressure");
  const p = r.match.pressure;
  if (!p) throw Error();
  p.gun = ["dud"];
  p.pool = [];
  play(r, p.turn, "fire");
  const body = view(r);
  expect(body.embeds[0]?.title).toContain("和局");
  play(r, "41", "agree");
  expect(view(r)).toEqual(body);
  play(r, "", "timeout");
  r.result = "本局结束。";
  expect(view(r).components).toEqual([]);
});
it("滚动保留短文字和当前面板，连续空枪只编辑一次，领奖与处罚复用同一结算卡", async () => {
  const r = setup("devil");
  r.opening = true;
  const d = r.match.devil;
  if (!d) throw Error();
  d.shells = [false, false, true, false, true, false, true];
  const state: State = {
    rooms: { "31": r },
    app: "11",
    guild: "12",
    garbage: {},
    book: emptyRecords(),
    version: 1,
    mutes: {},
    locks: {},
    audit: [],
    recent: [],
    names: [],
    nextCheck: 0,
  };
  let id = 100,
    alerts = 0;
  const cards = new Map<string, ReturnType<typeof view>>();
  const api = messages(
    state,
    async (method, path, body) => {
      const key = method === "POST" ? String(++id) : (path.split("/").at(-1) ?? "");
      if (method !== "POST") expect(cards.has(key)).toBe(true);
      if (method === "DELETE") {
        cards.delete(key);
        return;
      }
      const b = body as ReturnType<typeof view>;
      if (b.allowed_mentions.users) alerts++;
      cards.set(key, { ...cards.get(key), ...b });
      return { id: key, channel_id: "31", author: { id: "11" } };
    },
    () => {},
  );
  const send = async () => {
    await api.publish("31", r);
    expect(cards.size).toBeLessThanOrEqual(3);
    expect([...cards.values()].filter((c) => c.embeds.length)).toHaveLength(1);
    for (const c of [...cards.values()].slice(0, -1)) {
      expect(c.content).not.toBe("");
      expect(c.components).toHaveLength(0);
    }
  };
  await send();
  for (const action of ["self", "self", "opponent", "self", "opponent"]) {
    play(r, r.match.devil?.turn ?? "", action);
    await send();
  }
  expect(id).toBe(105);
  const last = r.messages.at(-1);
  play(r, "41", "surrender");
  await send();
  expect(cards.size).toBe(1);
  r.result = "🛡️ 未确认生效。";
  r.revision++;
  await send();
  expect(r.messages).toEqual([last]);
  expect(cards.get(last ?? "")?.components).toEqual([]);
  expect(alerts).toBe(1);
});
it("最高道具数仍保留全部可用交互，换弹后不同操作者的个人空弹记录不串联", () => {
  const room = setup("devil");
  const d = room.match.devil;
  if (!d?.seats["41"] || !d.seats["42"]) throw Error();
  d.seats["41"].inventory = ["adrenaline", "phone", "inverter", "cigarette"];
  d.seats["42"].inventory = ["handcuffs", "magnifier", "phone", "medicine"];
  d.shells = [false, false];
  play(room, "41", "self");
  const rows = view(room).components;
  const ids = rows.flatMap((row) => row.components.map((x) => x.custom_id.split(":").at(-1)));
  expect(rows.length).toBeLessThanOrEqual(5);
  expect(rows.every((row) => row.components.length <= 5)).toBe(true);
  expect(ids.sort()).toEqual([...room.match.buttons.map((x) => x.id), "gameinfo"].sort());
  play(room, "41", "self");
  expect(room.match.devil?.turn).toBe("42");
  expect(room.match.display?.event).toBe("reload");
  expect(room.match.display?.safe).toBe(0);
});
it("旧版仅面板消息在编辑失败时进入本局清理队列，新面板继续可用", async () => {
  const room = setup("duel");
  room.messages = ["102"];
  const state: State = {
    rooms: { "31": room },
    app: "11",
    guild: "12",
    garbage: {},
    book: emptyRecords(),
    version: 1,
    mutes: {},
    locks: {},
    audit: [],
    recent: [],
    names: [],
    nextCheck: 0,
  };
  const deleted: string[] = [];
  const api = messages(
    state,
    async (method, path) => {
      if (method === "PATCH") throw Error("不能清空旧卡片");
      if (method === "DELETE") {
        deleted.push(path);
        return;
      }
      return { id: "103", channel_id: "31", author: { id: "11" } };
    },
    () => {},
  );
  await api.publish("31", room);
  expect(room.messages).toEqual(["103"]);
  expect(deleted).toEqual(["/channels/31/messages/102"]);
  expect(view(room).components).not.toEqual([]);
  expect(room.lineMemory?.last?.choice.text).toBeTruthy();
  const resumed = JSON.parse(JSON.stringify(room)) as Room;
  expect(view(resumed, 0, 0, "31")).toEqual(view(room, 0, 0, "31"));
});
it("满弹巢哑弹不因位置、其余弹药种类及未使用库存泄露暗位", () => {
  const room = setup("pressure");
  const p = room.match.pressure;
  if (!p) throw Error();
  p.gun = ["dud", "live", "live", "live", "live", "live"];
  p.initialDuds = 2;
  p.pool = ["live", "dud", "live"];
  const other = structuredClone(room);
  const alt = other.match.pressure;
  if (!alt) throw Error();
  alt.gun = ["dud", "dud", "live", "live", "live", "live"];
  alt.pool = ["live", "live", "live"];
  play(room, p.turn, "fire");
  play(other, alt.turn, "fire");
  expect(room.match.display?.event).toBe("fullDud");
  expect(view(room)).toEqual(view(other));
  expect(view(room).embeds[0]?.fields[0]?.name).toContain("哑　[?]");
});
