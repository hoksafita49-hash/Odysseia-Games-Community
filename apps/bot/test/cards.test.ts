import { describe, expect, it } from "vitest";
import { createCards, createFriendCards, privateInvitation } from "../src/cards.js";

const { render, decode } = createCards(["x1"]);
const room = { game: "x1", host: "青石", players: 1, capacity: 2 } as const;
const offer = { ...room, open: 0, reserved: 1, expiresAt: 300_000, now: 1_000 } as const;

function controls(card: ReturnType<typeof render>) {
  return card.components.flatMap((row) => row.components);
}

describe("好友内测卡片", () => {
  it("常驻文案保留六款，游戏菜单只列已开放项，未提供的数据不补零", () => {
    const card = render({ op: "publish" }, { actions: ["join", "mine", "help"] });
    expect(card.embeds[0]).toEqual({
      title: "✦ 𝑶𝒅𝒚𝒔𝒔𝒆𝒊𝒂 𝑮𝒂𝒎𝒆𝒔 ✦",
      color: 0xe778a0,
      footer: { text: "✧ 免费开放  ·  中国象棋" },
      description:
        "**随时组局，尽兴而玩。**\n\n斗地主 · 中国象棋 · 大众麻将\n四川麻将 · 炸弹猫 · 骗子酒馆",
    });
    expect(controls(card)[0]).toMatchObject({
      type: 3,
      placeholder: "请选择想玩的游戏",
      options: [
        {
          label: "中国象棋",
          value: "x1",
          emoji: { name: "🏮" },
          description: "2 人  ·  免费私人房",
        },
      ],
    });
    expect(card.components.map((row) => row.components.length)).toEqual([1, 3]);
    expect(controls(card).slice(1)).toMatchObject([
      { label: "加入房间", emoji: { name: "🚪" } },
      { label: "我的房间", emoji: { name: "🏠" } },
      { label: "游戏指南", emoji: { name: "📖" } },
    ]);
    expect(JSON.stringify(card)).not.toMatch(
      /金币|战绩|成就|签到|救济|排行榜|每日|离线样例|引线工坊|雾港验印/,
    );
    expect(createCards([]).render({ op: "panel" }, {}).components).toEqual([]);
    expect(
      createCards([]).decode({ component_type: 3, custom_id: "og:1:game", values: ["x1"] }),
    ).toBeUndefined();
  });

  it("使用真实零值，未交付横幅时不引用缺失附件", () => {
    const card = render({ op: "panel" }, { online: 0, playing: 1, status: "online" });
    expect(card.embeds[0]).not.toHaveProperty("image");
    const text = JSON.stringify(card);
    expect(text).toContain("在线 0 人");
    expect(text).toContain("对局中 1 桌");
    expect(text).not.toMatch(/今日|等待开局/);
  });

  it("从实际控件往返两人象棋、建房、挑选一人、查看收到的邀请，原面板不变", () => {
    const home = render({ op: "panel" }, { actions: ["join", "mine"] });
    const initial = JSON.stringify(home);
    const send = (card: ReturnType<typeof render>, index: number, values?: string[]) => {
      const item = controls(card)[index];
      if (!item || !("custom_id" in item)) throw Error("未找到控件");
      return decode({
        component_type: item.type,
        custom_id: item.custom_id,
        ...(values ? { values } : {}),
      });
    };
    const picked = send(home, 0, ["x1"]);
    expect(picked).toEqual({ op: "game", game: "x1" });
    if (!picked) throw Error("选择失败");
    const chess = render(picked, { available: 0, actions: ["create", "rules"] });
    expect(chess).toMatchObject({
      flags: 64,
      embeds: [{ title: "🏮  中国象棋  ✧", description: expect.stringContaining("2 人") }],
    });
    expect(JSON.stringify(chess)).toContain("可用房间 0 间");
    expect(send(chess, 0)).toEqual({ op: "create", game: "x1" });
    expect(send(chess, 1)).toEqual({ op: "rules", game: "x1" });
    expect(send(chess, 2)).toEqual({ op: "panel" });
    const mine = render({ op: "create", game: "x1" }, { room, actions: ["invite"] });
    expect(mine).toMatchObject({ flags: 64 });
    expect(send(mine, 0, ["101"])).toEqual({ op: "invite", game: "x1", targetId: "101" });
    expect(send(mine, 0, ["101", "102"])).toBeUndefined();
    expect(send(mine, 0, ["0"])).toBeUndefined();
    expect(send(home, 1)).toEqual({ op: "join" });
    const card = render({ op: "join" }, { invitation: offer, actions: ["join", "rules"] });
    expect(card).toMatchObject({ flags: 64, allowed_mentions: { parse: [] } });
    expect(send(card, 0)).toEqual({ op: "join", game: "x1" });
    expect(JSON.stringify(home)).toBe(initial);
  });

  it("本人入席后只使用获准同源的私密按钮，常驻消息不带链接，满座收起邀请", () => {
    const origin = "https://game.example.invalid";
    const cards = createCards(["x1"], origin);
    const privateLink = `${origin}/`;
    const seated = { room: { ...room, players: 2 }, privateLink, actions: ["invite"] } as const;
    const reply = cards.render({ op: "join", game: "x1" }, seated);
    expect(cards.privateLink(seated)).toBe(privateLink);
    expect(controls(reply)[0]).toMatchObject({
      type: 2,
      style: 5,
      label: "进入房间",
      url: privateLink,
    });
    expect(controls(reply).some((item) => item.type === 5)).toBe(false);
    expect(JSON.stringify(cards.render({ op: "publish" }, seated))).not.toContain(origin);
    for (const url of [
      "http://game.example.invalid",
      "https://game.example.invalid.bad",
      "https://a@game.example.invalid/",
    ]) {
      expect(cards.privateLink({ ...seated, privateLink: url })).toBeUndefined();
    }
    expect(cards.privateLink({ privateLink })).toBeUndefined();
    expect(createCards([]).privateLink(seated)).toBeUndefined();
  });

  it("私人邀请不带定位值、预览图和提及，过期时不暴露房主或接受按钮", () => {
    const invitation = {
      ...offer,
      host: "<@122> @everyone\n[访问](https://example.invalid) **甲**",
      secret: "绝不透传",
    };
    const card = render({ op: "join" }, { invitation, actions: ["join"] });
    const text = JSON.stringify(card);
    expect(text).toContain("1/2");
    expect(text).toContain("公开空位 0");
    expect(text).toContain("预留 1 席");
    expect(text).toContain("<t:300:R>");
    expect(text).not.toMatch(/@everyone|<@|https:|绝不透传|image|thumbnail/);
    const expired = render(
      { op: "join" },
      { invitation: { ...offer, now: offer.expiresAt }, actions: ["join"] },
    );
    expect(JSON.stringify(expired)).not.toMatch(/青石|接受邀请|预留/);
    expect(expired).toEqual(render({ op: "join" }, {}));
  });

  it("拒绝旧版、未放行项、组件类型错配和夹带多值", () => {
    for (const values of [["d1"], ["x1", "x1"], ["toString"], []]) {
      expect(decode({ component_type: 3, custom_id: "og:1:game", values })).toBeUndefined();
    }
    for (const id of [
      "album:1:menu",
      "og:1:create:fog",
      "og:1:game",
      "og:1:create:x1:more",
      "og:1:roles",
      "og:1:publish",
    ]) {
      expect(decode({ component_type: 2, custom_id: id })).toBeUndefined();
    }
    expect(decode({ component_type: 2, custom_id: "og:1:create:x1", values: [] })).toBeUndefined();
  });

  it("本服管理仅展示已开放的面板操作，维护期间仍可找回本人房间", () => {
    const admin = render({ op: "admin" }, { actions: ["publish"] });
    expect(admin).toMatchObject({ flags: 64 });
    expect(controls(admin)).toEqual([]);
    expect(JSON.stringify(admin)).toContain("/全服游戏管理");
    expect(JSON.stringify(admin)).toContain("常驻面板");
    expect(JSON.stringify(admin)).not.toMatch(/授权|身份组|互通|调账|金币|解散|维护/);
    expect(JSON.stringify(render({ op: "admin" }, {}))).not.toContain("发布面板");
    const paused = render(
      { op: "game", game: "x1" },
      { status: "maintenance", actions: ["create", "mine"] },
    );
    expect(JSON.stringify(paused)).not.toContain("创建房间");
    expect(JSON.stringify(paused)).toContain("我的房间");
  });
});

describe("首阶段装配", () => {
  const origin = "https://game.example.invalid";
  const ports = createFriendCards(["x1"], origin);
  const ok = { status: "ok", online: 0, waiting: 1, playing: 2 } as const;
  const active = { ...ok, game: "x1", members: 1, capacity: 2 } as const;
  const link = `${origin}/entry/synthetic`;
  function roster(count: number) {
    return {
      id: "11111111-2222-4333-8444-000000000000",
      hostId: "100",
      memberIds: Array.from({ length: count }, (_, index) => String(100 + index)),
      pending: [],
      revision: count,
    };
  }

  it("面板转象棋，建房者选好友，好友从原区加入并获得自己的入口", () => {
    const home = ports.render({ op: "publish" }, ok);
    expect(home).not.toHaveProperty("flags");
    expect(JSON.stringify(home)).toContain("在线 0 人");
    const board = ports.render({ op: "game", game: "x1" }, ok);
    expect(controls(board)).toMatchObject([
      { label: "创建房间" },
      { label: "我的房间" },
      { label: "游戏规则" },
      { label: "返回" },
    ]);
    const host = ports.render(
      { op: "create", game: "x1" },
      { ...active, team: roster(1), link },
      "100",
    );
    expect(controls(host)).toMatchObject([
      { type: 5 },
      { style: 5, url: link },
      { label: "刷新" },
      { label: "退出组队" },
      { label: "解散房间" },
    ]);
    expect(host.embeds[0]?.description).toContain("<@100>");
    const invited = { ...active, status: "invited", expiresAt: 1900000000, link } as const;
    const receipt = ports.render({ op: "invite", game: "x1", targetId: "101" }, invited);
    expect(ports.privateLink(invited)).toBeUndefined();
    expect(JSON.stringify(receipt)).toContain("<t:1900000000:R>");
    expect(JSON.stringify(receipt)).toContain("「加入房间」");
    expect(JSON.stringify(receipt)).not.toContain(link);
    const joined = ports.render(
      { op: "join" },
      { ...active, members: 2, team: roster(2), link },
      "101",
    );
    expect(joined.flags).toBe(64);
    expect(controls(joined)).toMatchObject([
      { style: 5, url: link },
      { label: "刷新" },
      { label: "退出组队" },
    ]);
    expect(JSON.stringify(joined)).toContain("2/2");
  });

  it("使用指令时不要求预填游戏或目标，空缺字段不补猜", () => {
    expect(controls(ports.render({ op: "create" }, ok))[0]).toMatchObject({ type: 3 });
    const picker = controls(ports.render({ op: "invite" }, ok))[0];
    if (picker?.type !== 5) throw Error("缺少好友选择");
    expect(
      ports.decode({ component_type: 5, custom_id: picker.custom_id, values: ["137"] }),
    ).toEqual({ op: "invite", targetId: "137" });
    const mine = ports.render({ op: "mine" }, { ...ok, link });
    expect(controls(mine)[0]).toMatchObject({ label: "我的房间" });
    expect(JSON.stringify(mine)).not.toMatch(/中国象棋|undefined|NaN|房主 ·|synthetic/);
  });

  it("短链不进入邀请、常驻、管理及失败回复，拒绝跨站和未开放游戏", () => {
    for (const op of ["invite", "publish", "panel", "game", "admin", "help"]) {
      expect(JSON.stringify(ports.render({ op, game: "x1" }, { ...active, link }))).not.toContain(
        link,
      );
    }
    for (const status of [
      "no_room",
      "not_host",
      "full",
      "expired",
      "cooldown",
      "unavailable",
      "occupied",
      "wrong_area",
      "forbidden",
    ] as const) {
      const result = { ...active, link, status };
      expect(ports.privateLink(result)).toBeUndefined();
      expect(JSON.stringify(ports.render({ op: "join" }, result))).not.toMatch(
        /synthetic|进入房间|1\/2/,
      );
    }
    expect(() => ports.render({ op: "publish" }, { ...ok, status: "forbidden" })).toThrow();
    expect(ports.privateLink({ ...ok, link: "https://elsewhere.invalid/" })).toBeUndefined();
    expect(ports.privateLink({ ...active, game: "d1", link })).toBeUndefined();
    expect(createFriendCards([], origin).privateLink({ ...ok, link })).toBeUndefined();
  });

  it("不接管 Bot 的区域管理，未放行时不显示好友选择，创建缺少入口时只引导本人查询", () => {
    for (const action of ["allow", "exclude", "remove"]) {
      expect(ports.decode({ component_type: 2, custom_id: `og:area:1:${action}` })).toBeUndefined();
    }
    const closed = createFriendCards([], origin);
    expect(controls(closed.render({ op: "invite" }, ok))).toEqual([]);
    expect(controls(closed.render({ op: "publish" }, ok))).toEqual([]);
    const created = ports.render({ op: "create", game: "x1" }, active);
    expect(controls(created)[0]).toMatchObject({ label: "我的房间" });
    expect(controls(created).every((item) => item.type !== 2 || item.style !== 5)).toBe(true);
    expect(ports.decode({ component_type: 2, custom_id: "og:1:join:x1" })).toBeUndefined();
  });

  it.each([
    ["fuse", "炸弹猫", "2～5 人", 5, "秘密"],
    ["fog", "骗子酒馆", "4 人", 4, "质疑"],
  ] as const)(
    "%s 按私服单独接入，同桌菜单、邀请和原席人数与房间一致",
    (game, name, range, capacity, rule) => {
      const cards = createFriendCards(["x1", "fuse", "fog"], origin);
      const result = { ...ok, games: ["x1", game] as const };
      const home = cards.render({ op: "publish" }, result);
      const menu = controls(home)[0];
      if (menu?.type !== 3) throw Error("缺少入口");
      expect(
        menu.options.filter((o) => !o.value.startsWith("preview:")).map((o) => o.value),
      ).toEqual(["x1", game]);
      expect(menu.options.find((o) => o.value === game)).toMatchObject({
        label: name,
        description: expect.stringContaining(range),
      });
      const choice = cards.decode({ component_type: 3, custom_id: menu.custom_id, values: [game] });
      expect(choice).toEqual({ op: "game", game });
      const play = cards.render({ op: "game", game }, result);
      expect(controls(play)).toEqual(
        expect.arrayContaining([expect.objectContaining({ custom_id: "og:1:create:" + game })]),
      );
      const help = cards.render({ op: "rules", game }, result);
      expect(help.embeds[0]?.description).toContain(rule);
      for (const members of [1, capacity - 1]) {
        const seated = { ...result, game, members, capacity };
        expect(privateInvitation(seated)).toContain(
          name + " · 免费私人房 · " + members + "/" + capacity,
        );
        const invite = cards.render({ op: "invite" }, seated);
        expect(invite.embeds[0]?.description).toContain(members + "/" + capacity);
        expect(controls(invite).some((x) => x.type === 5)).toBe(true);
      }
      expect(
        privateInvitation({ ...result, game, members: 1, capacity: capacity - 1 }),
      ).toBeUndefined();
      const atLimit = cards.render(
        { op: "invite" },
        { ...result, game, members: capacity, capacity },
      );
      expect(controls(atLimit).some((x) => x.type === 5)).toBe(false);
      expect(cards.privateLink({ ...result, game, link, games: ["x1"] })).toBeUndefined();
    },
  );

  describe("四款好友卡片", () => {
    const cases = [
      ["x1", "中国象棋", 2, "红方先行"],
      ["d1", "斗地主", 3, "农民"],
      ["m1", "大众麻将", 4, "吃牌"],
      ["m2", "四川麻将", 4, "定缺"],
    ] as const;
    const cards = createFriendCards(
      cases.map(([game]) => game),
      origin,
    );
    const home = cards.render({ op: "publish" }, ok);
    function press(card: ReturnType<typeof render>, label: string | 3 | 5, value?: string) {
      const item = controls(card).find((c) =>
        c.type === 2 ? c.label === label : c.type === label,
      );
      if (!item || !("custom_id" in item)) throw Error(`缺少控件 ${label}`);
      const intent = cards.decode({
        component_type: item.type,
        custom_id: item.custom_id,
        ...(value ? { values: [value] } : {}),
      });
      if (!intent) throw Error(`控件未被识别 ${label}`);
      return intent;
    }

    it("指南只列本次开放的游戏与人数，多人桌可逐一邀请，仍需每位玩家准备", () => {
      const help = cards.render(press(home, "游戏指南"), ok);
      const text = help.embeds[0]?.description;
      for (const [, name, size] of cases) expect(text).toContain(`${name} ${size} 人`);
      expect(text).toMatch(/逐一邀请/);
      expect(text).toMatch(/提前.*网页.*每位玩家.*准备/);
      expect(text).not.toContain("/游戏");
      expect(text).toContain("「游戏设置」");
      expect(text).not.toMatch(/自助开启|自助关闭/);
      expect(text).not.toMatch(/双方|炸弹猫|骗子酒馆/);
      expect(JSON.stringify(ports.render({ op: "help" }, ok))).not.toMatch(/斗地主|麻将/);
      expect(ports.decode({ component_type: 2, custom_id: "og:1:rules:d1" })).toBeUndefined();
    });

    it.each(cases)(
      "%s 选游戏、开桌、定向邀请、接受及回原房分别使用对应人数",
      (game, name, capacity) => {
        const menu = controls(home)[0];
        if (menu?.type !== 3) throw Error("缺少菜单");
        expect(menu.options.find((option) => option.value === game)).toMatchObject({
          label: name,
          description: expect.stringContaining(`${capacity} 人`),
        });
        const selected = press(home, 3, game);
        expect(selected).toEqual({ op: "game", game });
        const board = cards.render(selected, { ...ok, game });
        expect(board.embeds[0]?.description).toContain(`${capacity} 人`);
        const create = press(board, "创建房间");
        expect(create).toEqual({ op: "create", game });
        const join = press(home, "加入房间");
        expect(join).toEqual({ op: "join" });
        for (const intent of [create, join]) {
          const url = `${link}/${intent.op}`;
          const members = intent.op === "create" ? 1 : 2;
          const entry = cards.render(
            intent,
            { ...ok, game, link: url, members, capacity, team: roster(members) },
            String(99 + members),
          );
          expect(entry.flags).toBe(64);
          expect(entry.embeds[0]?.title).toContain(name);
          expect(entry.embeds[0]?.description).toContain(`${members}/${capacity} 人`);
          expect(entry.embeds[0]?.description).not.toMatch(/双方|先点「进入房间」/);
          expect(controls(entry).filter((c) => c.type === 2 && c.style === 5)).toMatchObject([
            { style: 5, url },
          ]);
        }
        const seat = { ...ok, game, members: capacity - 1, capacity };
        const seats = `${seat.members}/${capacity} 人`;
        const pick = cards.render({ op: "invite" }, seat);
        expect(pick.embeds[0]?.description).toContain(seats);
        const invite = press(pick, 5, "101");
        expect(invite).toEqual({ op: "invite", game, targetId: "101" });
        const receipt = cards.render(invite, {
          ...seat,
          status: "invited",
          link,
          inviteId: "不可见",
        });
        expect(receipt).toMatchObject({ flags: 64, allowed_mentions: { parse: [] } });
        expect(receipt.embeds[0]?.description).toContain(seats);
        expect(JSON.stringify(receipt)).not.toMatch(/双方|不可见|synthetic|<@/);
        expect(privateInvitation(seat)).toContain(`${name} · 免费私人房 · ${seats}`);
        const mine = cards.render(
          press(receipt, "我的房间"),
          { ...seat, members: capacity, team: roster(capacity), link },
          "100",
        );
        expect(mine.embeds[0]?.description).toContain(`${capacity}/${capacity} 人`);
        expect(controls(mine)).toMatchObject([
          { style: 5, url: link },
          { label: "刷新" },
          { label: "退出组队" },
          { label: "解散房间" },
        ]);
      },
    );

    it.each(cases)("%s 查看本款规则和开局人数，不透出个人入口", (game, name, size, rule) => {
      const board = cards.render(press(home, 3, game), ok);
      const intent = press(board, "游戏规则");
      expect(intent).toEqual({ op: "rules", game });
      const detail = cards.render(intent, { ...ok, game, link });
      expect(detail.flags).toBe(64);
      expect(detail.embeds[0]?.title).toContain(name);
      expect(detail.embeds[0]?.description).toContain(`${size} 人`);
      expect(detail.embeds[0]?.description).toContain(rule);
      expect(JSON.stringify(detail)).not.toMatch(/synthetic|双方/);
      expect(press(detail, "返回")).toEqual({ op: "panel" });
    });

    it.each(cases)("%s 满席不再选人，重复邀请提示同一好友冷却", (game, _, capacity) => {
      const full = { ...ok, game, members: capacity, capacity, link };
      expect(privateInvitation(full)).toBeUndefined();
      const created = cards.render(
        { op: "create", game },
        { ...full, team: roster(capacity) },
        "100",
      );
      expect(created.embeds[0]?.title).toContain("人员已齐");
      expect(controls(created).some((item) => item.type === 5)).toBe(false);
      expect(created.embeds[0]?.description).not.toContain("/游戏 邀请");
      for (const status of ["ok", "full", "cooldown"] as const) {
        const result = { ...full, status, members: status === "cooldown" ? 1 : capacity };
        const reply = cards.render(
          { op: "invite", game, ...(status === "ok" ? {} : { targetId: "101" }) },
          result,
        );
        expect(reply.embeds[0]?.description).toContain(
          status === "cooldown" ? "同一位好友每 60 秒" : "房间已满",
        );
        expect(controls(reply).some((item) => item.type === 5)).toBe(false);
        if (status !== "cooldown") {
          expect(reply.embeds[0]?.description).toContain(`${capacity}/${capacity} 人`);
          expect(reply.embeds[0]?.description).toContain("邀请");
        }
        expect(JSON.stringify(reply)).not.toMatch(/synthetic|<@|已生成好友邀请|双方/);
      }
    });

    it("本区未开放与尚未装配分开说明，预览不能建房", () => {
      const partial = { ...ok, games: ["x1", "d1", "m2"] as const, restricted: ["m1"] as const };
      const home = cards.render({ op: "publish" }, partial);
      const menu = controls(home)[0];
      if (menu?.type !== 3) throw Error("缺少菜单");
      expect(menu.options.find((item) => item.value === "preview:m1")?.label).toBe(
        "大众麻将 · 本区未开放",
      );
      expect(menu.options.find((item) => item.value === "preview:fuse")?.label).toBe(
        "炸弹猫 · 开发中",
      );
      const tip = cards.render(press(home, 3, "preview:m1"), partial);
      expect(tip.embeds[0]?.title).toContain("本区未开放");
      expect(tip.flags).toBe(64);
      expect(controls(tip)).toMatchObject([{ label: "返回" }]);
      expect(JSON.stringify(home)).not.toContain("大众麻将 · 开发中");
    });
    it("按房间服务实际装配展示六款，开发中只看进度，斜杠创建只列可开桌项", () => {
      const partial = { ...ok, games: ["d1", "x1"] as const };
      const menu = controls(cards.render({ op: "publish" }, partial))[0];
      if (menu?.type !== 3) throw Error("缺少菜单");
      expect(menu.options.map((item) => item.label)).toEqual([
        "中国象棋",
        "斗地主",
        "大众麻将 · 开发中",
        "四川麻将 · 开发中",
        "炸弹猫 · 开发中",
        "骗子酒馆 · 开发中",
      ]);
      expect(menu.options[4]?.description).toContain("2～5 人");
      expect(menu.options.every((item) => item.description.includes("免费私人房"))).toBe(true);
      const closed = menu.options[4];
      if (!closed) throw Error("缺少开发进度");
      const preview = press(cards.render({ op: "panel" }, partial), 3, closed.value);
      const info = cards.render(preview, partial);
      expect(info.flags).toBe(64);
      expect(info.embeds[0]?.description).toContain("炸弹猫");
      expect(info.embeds[0]?.description).not.toMatch(/骗子酒馆|四川麻将/);
      const m1Preview = press(cards.render({ op: "panel" }, partial), 3, "preview:m1");
      const fresh = cards.render(m1Preview, { ...ok, games: ["x1", "m1"] });
      expect(JSON.stringify(fresh)).toContain("目录已更新");
      expect(controls(fresh)).toMatchObject([{ label: "返回" }]);
      expect(controls(info)).toMatchObject([{ label: "返回" }]);
      expect(cards.decode({ component_type: 2, custom_id: "og:1:create:fuse" })).toBeUndefined();
      const create = controls(cards.render({ op: "create" }, partial))[0];
      if (create?.type !== 3) throw Error("缺少开桌选项");
      expect(create.options.map((x) => x.value)).toEqual(["x1", "d1"]);
      expect(JSON.stringify(cards.render({ op: "help" }, partial))).not.toContain("四川麻将");
      expect(JSON.stringify(cards.render({ op: "game", game: "m2" }, partial))).not.toContain(
        "创建房间",
      );
      expect(cards.privateLink({ ...partial, game: "m2", link })).toBeUndefined();
      const full = controls(
        cards.render({ op: "publish" }, { ...ok, games: cases.map(([g]) => g) }),
      )[0];
      if (full?.type !== 3) throw Error("缺少四桌选项");
      expect(full.options.filter((x) => !x.label.includes("开发中")).map((x) => x.value)).toEqual([
        "x1",
        "d1",
        "m1",
        "m2",
      ]);
    });

    it("维护期间仍可浏览已装配游戏与规则，空目录不提示选择不存在的开桌项", () => {
      const paused = { ...ok, siteClosed: true as const, games: cases.map(([game]) => game) };
      const home = cards.render({ op: "publish" }, paused);
      expect(home.embeds[0]?.description).toContain("服务维护中");
      expect(controls(home).map((x) => x.type)).toEqual([3, 2]);
      const board = cards.render(press(home, 3, "m2"), paused);
      expect(controls(board)).toMatchObject([{ label: "游戏规则" }, { label: "返回" }]);
      expect(JSON.stringify(board)).not.toContain("创建房间");
      expect(JSON.stringify(cards.render({ op: "create" }, paused))).toContain("服务维护中");
      const guide = JSON.stringify(cards.render({ op: "help" }, paused));
      expect(guide).toContain("游戏规则");
      expect(guide).not.toMatch(/邀请好友|创建房间|我的房间/);
      for (const op of ["create", "help"]) {
        const message = cards.render({ op }, { ...ok, games: [] });
        expect(JSON.stringify(message)).not.toMatch(/选好游戏|从菜单选游戏/);
      }
    });

    it("房间暂不可邀请但仍有空席时，不误报满席或泄露链接", () => {
      const reply = cards.render(
        { op: "invite" },
        { ...ok, game: "m2", status: "full", members: 2, capacity: 4, link },
      );
      expect(reply.embeds[0]?.description).toContain("2/4 人");
      expect(reply.embeds[0]?.description).toContain("暂时不能邀请");
      expect(JSON.stringify(reply)).not.toMatch(/已满|synthetic|选择一位/);
    });
  });
});
