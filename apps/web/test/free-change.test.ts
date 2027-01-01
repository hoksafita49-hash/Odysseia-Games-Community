import { expect, it, vi } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import FreeTableRoom from "../src/FreeTableRoom.vue";
import {
  changeFree,
  changeGames,
  type FreeRoom,
  matchesRoom,
  type Offer,
} from "../src/free-room.js";

const four = (["d1", "x1", "m1", "m2"] as const).map(
  (game): Offer => ({ game, mode: "free", preset: "standard", label: "标准" }),
);
const six = [
  ...four,
  ...(["fuse", "fog"] as const).map(
    (game): Offer => ({ game, mode: "free", preset: "standard", label: "标准" }),
  ),
];
function member(seat: 0 | 1 | 2 | 3) {
  return { seat, displayName: `玩家${seat}`, ready: false, online: true, reconnectUntil: null };
}
const members = ([0, 1, 2, 3] as const).map(member);
const result = {
  roomId: "原房",
  gameId: "原局",
  epoch: 3,
  readyEpoch: 7,
  version: 18,
  phase: "finished",
  summary: "本局结束",
  mode: "free",
  game: "m2",
  host: 1,
  self: 1,
  members,
  timing: "标准",
} as const satisfies FreeRoom;
const proposed = {
  ...result,
  readyEpoch: 8,
  change: { game: "m1", approved: [1] },
} as const satisfies FreeRoom;
const waiting = {
  ...result,
  gameId: null,
  phase: "waiting",
  locator: null,
  members: [
    { ...member(0), online: false, reserved: true },
    member(1),
    { ...member(2), online: false, ready: true, reconnectUntil: 2000 },
  ],
} as const satisfies FreeRoom;

it("只选当前目录里的其他免费标准游戏，超员不发送，缺人可留队补位", () => {
  const offers: Offer[] = [
    ...four,
    ...four,
    { game: "fog", mode: "free", preset: "other", label: "测试" },
  ];
  expect(changeGames(offers, result.game)).toEqual(["d1", "x1", "m1"]);
  expect(changeGames(six, result.game)).toEqual(["d1", "x1", "m1", "fuse", "fog"]);
  for (const game of ["m2", "x1", "d1", "fog", "fuse"] as const)
    expect(changeFree(result, 3, offers, game, true)).toBeNull();
  expect(changeFree(result, 3, six, "fuse", true)).toMatchObject({ game: "fuse" });
  const short = { ...result, members: members.slice(0, 2) };
  expect(changeFree(short, 3, four, "m1", true)).toMatchObject({ game: "m1" });
});

it("房主提议或撤销，成员只能回应当前提议，命令不携带席位和名单", () => {
  const request = {
    type: "change",
    game: "m1",
    actionId: expect.any(String),
    roomId: "原房",
    gameId: "原局",
    readyEpoch: 7,
    accept: true,
  };
  expect(changeFree(result, 3, four, "m1", true)).toEqual(request);
  expect(changeFree(result, 3, four, "m1", false)).toBeNull();
  expect(changeFree({ ...result, self: 2 }, 3, four, "m1", true)).toBeNull();
  expect(changeFree(proposed, 3, four, "m1", false)).toEqual({
    ...request,
    readyEpoch: 8,
    accept: false,
  });
  expect(changeFree(proposed, 3, four, "m1", true)).toBeNull();
  const guest = { ...proposed, self: 2 } as const;
  for (const accept of [true, false]) {
    expect(changeFree(guest, 3, four, "m1", accept)).toEqual({ ...request, readyEpoch: 8, accept });
    expect(changeFree(guest, 3, six, "fog", accept)).toBeNull();
    expect(changeFree(guest, 4, four, "m1", accept)).toBeNull();
    expect(changeFree(guest, 3, [], "m1", accept)).toBeNull();
    expect(changeFree(waiting, 3, four, "m1", accept)).toBeNull();
  }
});

it("已同意和再开互不代替，断线只保留原意向，换人后的旧席不能确认", () => {
  const room = {
    ...proposed,
    self: 2,
    members: members.map((p) => ({ ...p, ready: p.seat === 2 })),
  } as const;
  expect(changeFree(room, 3, four, "m1", true)).not.toBeNull();
  const approved = { ...room, change: { game: "m1", approved: [1, 2] } } as const;
  expect(changeFree(approved, 3, four, "m1", true)).toBeNull();
  const offline = { ...room, members: members.map((p) => ({ ...p, online: p.seat !== 2 })) };
  expect(changeFree(offline, 3, four, "m1", true)).toBeNull();
  expect(changeFree({ ...room, members: members.slice(0, 2) }, 3, four, "m1", true)).toBeNull();
  expect(matchesRoom(proposed, 3)).toBe(true);
  for (const approved of [[], [0], [1, 1], [1, 4], [1, 3, 0, 2]] as const)
    expect(matchesRoom({ ...result, change: { game: "m1", approved } }, 3)).toBe(false);
  for (const game of ["m2", "x1"] as const)
    expect(matchesRoom({ ...result, change: { game, approved: [1] } }, 3)).toBe(false);
  expect(matchesRoom({ ...proposed, ...waiting }, 3)).toBe(false);
});

async function renderRoom(
  room: FreeRoom,
  { offers = four, originalOnly = false, pending = false, error = "" } = {},
) {
  const request = vi.fn();
  const controls: (() => void)[] = [];
  const app = createSSRApp(() =>
    h(FreeTableRoom, {
      room,
      epoch: 3,
      offers,
      viaDiscord: true,
      originalOnly,
      pending,
      error,
      onRequest: request,
    }),
  );
  app.mixin({
    created() {
      if ("variant" in this.$props) controls.push(() => this.$emit("click"));
    },
  });
  const html = (await renderToString(app)).replaceAll(/<!--.*?-->/g, "");
  expect(request).not.toHaveBeenCalled();
  const labels = [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)].map((m) => m[1]?.trim());
  return {
    html,
    request,
    click(label: string) {
      const press = controls[labels.indexOf(label)];
      if (!press) throw Error(`未找到「${label}」按钮`);
      press();
    },
  };
}

async function page(...args: Parameters<typeof renderRoom>) {
  return (await renderRoom(...args)).html;
}

it("无需网页大厅，六款等待室的房主和队友都在准备前获知本局互动规则，开启时才带确认", async () => {
  for (const { game } of six)
    for (const self of [0, 1] as const)
      for (const on of [false, true]) {
        const room = {
          ...waiting,
          game,
          self,
          members: [member(0), member(1)],
          ...(on ? { socialEnabled: true as const } : {}),
        };
        expect(matchesRoom(room, 3)).toBe(true);
        const { html, click, request } = await renderRoom(room);
        const position = html.indexOf(on ? "表情和快捷语已开启" : "表情和快捷语已关闭");
        expect(position).toBeGreaterThan(-1);
        expect(position).toBeLessThan(html.indexOf("准备</button>"));
        if (game !== "x1") expect(html).toContain("局内不能发送自由文字");
        click("准备");
        const command = request.mock.calls[0]?.[1];
        expect(command).toMatchObject({ type: "ready", ready: true, readyEpoch: room.readyEpoch });
        if (on) expect(command.socialEnabled).toBe(true);
        else expect(command).not.toHaveProperty("socialEnabled");
      }
});
it("再开带上已展示的局内互动授权，取消准备与离席不需要确认", async () => {
  const finished = await renderRoom({ ...result, socialEnabled: true });
  expect(finished.html).toContain("表情和快捷语已开启");
  finished.click("再来一局");
  expect(finished.request.mock.calls[0]?.[1]).toMatchObject({ type: "again", socialEnabled: true });
  const joined = await renderRoom({
    ...waiting,
    socialEnabled: true,
    members: [{ ...member(1), ready: true }],
  });
  joined.click("取消准备");
  expect(joined.request.mock.calls[0]?.[1]).not.toHaveProperty("socialEnabled");
  for (const socialEnabled of [null, undefined, false, 1, "true"])
    expect(matchesRoom({ ...waiting, socialEnabled } as unknown as FreeRoom, 3)).toBe(false);
});

it("Discord 已入队等本人打开网页，与已入座、暂时离线、空席分开", async () => {
  expect(matchesRoom(waiting, 3)).toBe(true);
  expect(matchesRoom({ ...waiting, self: 0 }, 3)).toBe(false);
  for (const status of [{ ready: true }, { online: true }, { reconnectUntil: 1 }])
    expect(
      matchesRoom({ ...waiting, members: [{ ...waiting.members[0], ...status }, member(1)] }, 3),
    ).toBe(false);
  const html = await page(waiting);
  expect(html).toContain("已入座 2 / 4");
  expect(html).toContain("已入队 · 待入座");
  expect(html).toContain("暂时离线 · 已准备");
  expect(html).toContain("4 号位 · 等待入座");
  expect(html).toContain("我的房间");
  expect(html).toContain("邀请好友");
  expect(html).toContain("进入游戏");
  expect(html).not.toMatch(/\/游戏|#locator=|换游戏|再来一局/);
  expect(await page(waiting, { originalOnly: true })).not.toMatch(/邀请好友|进入游戏|>\s*准备\s*</);
});

it("失败、拒绝与取消均保留原局结算，只有可用房主能提议", async () => {
  const host = await page(result);
  expect(host).toMatch(/>\s*换游戏\s*</);
  expect(host).toMatch(/>\s*再来一局\s*</);
  expect(await page({ ...result, self: 0 })).not.toContain("换游戏");
  expect(await page(result, { offers: [] })).not.toContain("换游戏");
  const restricted = await page(proposed, { originalOnly: true });
  expect(restricted).toContain("本局结束");
  expect(restricted).not.toMatch(/同意|拒绝|换游戏|再来一局|大众麻将/);
  expect(await page(proposed)).toContain("撤销提议");
  const failure = await page({ ...proposed, self: 2 }, { error: "未能换游戏" });
  for (const text of ["本局结束", "未能换游戏", "大众麻将", "已同意 1 / 4", "同意", "拒绝"])
    expect(failure).toContain(text);
  expect(await page({ ...proposed, self: 0 }, { pending: true })).toMatch(
    /<button\b[^>]*disabled[^>]*>\s*同意\s*<\/button>/,
  );
  const short = { ...proposed, members: members.slice(0, 2) };
  expect(await page(short)).toContain("还差 2 人");
  const alone = { ...result, game: "x1", members: members.slice(1, 2) } as const;
  const outcome = await page(alone);
  expect(outcome).toContain("对手已离席");
  expect(outcome).toContain("我的房间");
  expect(outcome).not.toContain("/游戏");
});

it("只按本人点的按钮回复一次，等待回执和末席等人上线时禁用同意", async () => {
  for (const [self, label, accept] of [
    [1, "撤销提议", false],
    [2, "同意", true],
    [2, "拒绝", false],
  ] as const) {
    const room = { ...proposed, self };
    const { click, request } = await renderRoom(room);
    click(label);
    expect(request).toHaveBeenCalledExactlyOnceWith(room, {
      type: "change",
      actionId: expect.any(String),
      game: "m1",
      roomId: result.roomId,
      gameId: result.gameId,
      readyEpoch: proposed.readyEpoch,
      accept,
    });
  }
  const last = {
    ...proposed,
    self: 0,
    members: members.map((p) => ({ ...p, online: p.seat !== 2 })),
    change: { game: "m1", approved: [1, 2, 3] },
  } as const;
  const away = await renderRoom(last);
  expect(away.html).toContain("1 人暂时离线");
  expect(away.html).toMatch(/<button\b[^>]*disabled[^>]*>\s*同意\s*<\/button>/);
  away.click("同意");
  expect(away.request).not.toHaveBeenCalled();
  const blocked = await renderRoom({ ...last, members }, { pending: true });
  blocked.click("同意");
  blocked.click("拒绝");
  expect(blocked.request).not.toHaveBeenCalled();
  const back = await renderRoom({ ...last, members });
  back.click("同意");
  expect(back.request).toHaveBeenCalledTimes(1);
});

it("五人不能挤进四人桌，离席后保留原席号也能提议", async () => {
  const fifth = { ...member(0), seat: 4, displayName: "玩家4" } as const;
  const room = {
    ...result,
    host: 4,
    self: 4,
    game: "fuse",
    members: [...members, fifth],
    partyResult: { winner: 4, paint: null },
  } as const satisfies FreeRoom;
  const full = await page(room, { offers: six });
  expect(full).toContain("队伍有 5 人");
  expect(full).not.toMatch(/>\s*换游戏\s*</);
  expect(changeFree(room, 3, six, "fog", true)).toBeNull();
  const left = { ...room, members: room.members.slice(1) };
  const remaining = await renderRoom(left, { offers: six });
  remaining.click("换游戏");
  expect(remaining.request).not.toHaveBeenCalled();
  expect(changeFree(left, 3, six, "fog", true)).toMatchObject({ game: "fog", accept: true });
});
