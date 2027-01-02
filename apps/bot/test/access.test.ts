import { afterEach, expect, it, vi } from "vitest";
import type { AccessInput } from "../src/access.js";
import { type Authorization, authorization } from "../src/config/authorization.js";

// 仅在测试加载阶段替换代码模块，生产入口没有传入核心配置的位置。
const sample: Authorization = {
  developerId: "401",
  guildId: "101",
  playerRoleIds: ["201", "202"],
  managerRoleIds: ["301", "302"],
};
async function fixture(value: Authorization = sample) {
  vi.doMock("../src/config/authorization.js", () => ({
    authorization: value,
    botApplicationId: "991",
  }));
  return import("../src/access.js");
}
afterEach(() => {
  vi.doUnmock("../src/config/authorization.js");
  vi.resetModules();
});

const proof = {
  actorId: "402",
  guildId: "101",
  channelId: "503",
  ancestorIds: ["502", "501"],
  canView: true,
};
const areas = { guildId: "101", allowedIds: ["503"], textIds: ["502"], excludedIds: [] };
const request = {
  guildId: "101",
  channelId: "503",
  parentId: "502",
  channelType: 11,
  actorId: "402",
  roleIds: ["202"],
  op: "create",
  proof,
  areas,
} satisfies AccessInput;

it("区域关闭后已有招募仍可核对玩家资格，不能凭旧卡开新桌或绕过真实角色与访问限制", async () => {
  const { authorize } = await fixture();
  const closed = {
    ...request,
    areas: { ...areas, excludedIds: ["502"] },
    existingRecruitment: true as const,
  };
  for (const op of [
    "publicJoin",
    "join",
    "team",
    "mine",
    "teamLeave",
    "teamDisband",
    "enter",
    "withdraw",
  ]) {
    expect(authorize({ ...closed, op })).toBe(true);
    expect(authorize({ ...closed, op, roleIds: ["301"] })).toBe(false);
    expect(authorize({ ...closed, op, proof: { ...proof, canView: false } })).toBe(false);
    expect(authorize({ ...closed, op, guildId: "102" })).toBe(false);
  }
  for (const op of [
    "create",
    "invite",
    "inviteMany",
    "quick",
    "recruit",
    "publishRoom",
    "publish",
    "openWatch",
    "stopPublic",
  ])
    expect(authorize({ ...closed, op })).toBe(false);
});

it("核心只读，空配置不能由请求补值", async () => {
  expect(Object.isFrozen(authorization)).toBe(true);
  expect(Object.isFrozen(authorization.playerRoleIds)).toBe(true);
  expect(Object.isFrozen(authorization.managerRoleIds)).toBe(true);
  const api = await fixture({
    developerId: "",
    guildId: "",
    playerRoleIds: [],
    managerRoleIds: [],
  });
  expect(api.allowsGuild("101")).toBe(false);
  expect(api.loginRules("101")).toEqual([]);
  expect(api.authorize({ ...request, ...sample, authorization: sample } as AccessInput)).toBe(
    false,
  );
});

it("登录仅投影指定服的玩家组，返回值不能修改授权源", async () => {
  const { allowsGuild, loginRules, authorize } = await fixture();
  expect(allowsGuild("101")).toBe(true);
  expect(allowsGuild("102")).toBe(false);
  const rules = loginRules("101");
  expect(rules).toEqual([{ guildId: "101", roleIds: ["201", "202"] }]);
  rules[0]?.roleIds.push("302");
  expect(authorize({ ...request, roleIds: ["302"] })).toBe(false);
  expect(loginRules("101")[0]?.roleIds).toEqual(["201", "202"]);
  expect(loginRules("102")).toEqual([]);
  expect(loginRules("")).toEqual([]);
});

it.each([
  { ...sample, developerId: "" },
  { ...sample, guildId: "" },
  { ...sample, guildId: "1010" },
  { ...sample, playerRoleIds: [] },
  { ...sample, playerRoleIds: ["101"] },
  { ...sample, managerRoleIds: ["101"] },
  { ...sample, managerRoleIds: ["18446744073709551616"] },
])("缺项、错服、全员角色或无效 ID 均关闭入口 %#", async (config) => {
  const api = await fixture(config);
  expect(api.allowsGuild("101")).toBe(false);
  expect(api.loginRules("101")).toEqual([]);
  expect(api.authorize(request)).toBe(false);
});

it("其他服务器即使提供完全一致的成员身份和同位置证明也没有玩家或管理权限", async () => {
  const api = await fixture();
  const outside = {
    ...request,
    guildId: "102",
    proof: { ...proof, guildId: "102" },
    areas: { ...areas, guildId: "102" },
  };
  expect(api.authorize(outside)).toBe(false);
  expect(api.authorize({ ...outside, op: "areas", roleIds: ["301"] })).toBe(false);
  expect(
    api.authorize({
      ...outside,
      op: "admin",
      actorId: "401",
      proof: { ...outside.proof, actorId: "401" },
    }),
  ).toBe(false);
  expect(
    api.acceptsInvitation(
      { ...outside, op: "join" },
      { guildId: "102", channelId: "503", targetId: "402" },
    ),
  ).toBe(false);
});

it("正式服缺少玩家准入规则时不能装配登录策略", async () => {
  await fixture({ ...sample, playerRoleIds: [] });
  const { privatePolicy } = await import("../src/private-policy.js");
  expect(() => privatePolicy()).toThrow();
});

it("开发者及社区管理组可管理本服，参加游戏仍须命中本服玩家组", async () => {
  const { authorize } = await fixture();
  const developer = {
    ...request,
    actorId: "401",
    proof: { ...proof, actorId: "401" },
    roleIds: [],
  };
  const manager = { ...request, roleIds: ["302"] };
  for (const who of [developer, manager]) {
    expect(authorize({ ...who, op: "publish" })).toBe(true);
    expect(authorize(who)).toBe(false);
    expect(authorize({ ...who, roleIds: [...who.roleIds, "201"] })).toBe(true);
    expect(authorize({ ...who, op: "publish", proof: { ...who.proof, canView: false } })).toBe(
      false,
    );
    expect(authorize({ ...who, op: "publish", areas: { ...areas, excludedIds: ["503"] } })).toBe(
      false,
    );
  }
  expect(authorize({ ...developer, op: "maintenance" })).toBe(true);
  expect(authorize({ ...manager, op: "maintenance" })).toBe(false);
  expect(authorize({ ...request, op: "publish" })).toBe(false);
  expect(authorize({ ...request, roleIds: ["303"], op: "admin" })).toBe(false);
  for (const op of ["admin", "publish", "refresh", "remove", "areas", "status", "abnormalRoom"]) {
    expect(authorize({ ...request, roleIds: ["301"], op })).toBe(true);
    expect(authorize({ ...request, op })).toBe(false);
  }
  expect(authorize({ ...request, roleIds: ["203"] })).toBe(false);
  for (const op of ["adjust", "ban", "roles", "stats", "signIn", "openGuild", "toString"]) {
    expect(authorize({ ...developer, op } as AccessInput)).toBe(false);
    expect(authorize({ ...manager, op } as AccessInput)).toBe(false);
  }
});

it("只收真实成员与区域证据，不能用默认管理员、昵称或请求内的授权配置提权", async () => {
  const { authorize } = await fixture();
  const { proof: _proof, areas: _areas, ...interaction } = request;
  expect(authorize(interaction)).toBe(false);
  expect(authorize({ ...interaction, proof })).toBe(false);
  expect(authorize({ ...interaction, areas })).toBe(false);
  const forged = {
    ...request,
    roleIds: [],
    op: "admin",
    permissions: "8",
    administrator: true,
    nickname: "401",
    developerId: "402",
    managerRoleIds: ["202"],
  };
  expect(authorize(forged)).toBe(false);
  expect(authorize({ ...forged, roleIds: ["202"] })).toBe(false);
  for (const roleIds of [null, undefined, "202", [202], ["0202"], ["202", "坏值"]]) {
    expect(authorize({ ...request, roleIds } as AccessInput)).toBe(false);
  }
  for (const ancestorIds of [["501"], ["502", "502"], ["502", "503"]]) {
    expect(authorize({ ...request, proof: { ...proof, ancestorIds } })).toBe(false);
  }
});

it("拒绝其他服务器的身份组、授权区域或成员访问证明", async () => {
  const { authorize } = await fixture();
  expect(
    authorize({
      ...request,
      guildId: "102",
      roleIds: ["203"],
      proof: { ...proof, guildId: "102" },
      areas: { ...areas, guildId: "102" },
    }),
  ).toBe(false);
  expect(authorize({ ...request, areas: { ...areas, guildId: "102" } })).toBe(false);
  for (const evidence of [
    undefined,
    null,
    { ...proof, guildId: "102" },
    { ...proof, channelId: "502" },
    { ...proof, actorId: "401" },
    { ...proof, canView: false },
    { ...proof, canView: 1 },
    { ...proof, ancestorIds: undefined },
    { ...proof, ancestorIds: ["502", ""] },
  ])
    expect(authorize({ ...request, proof: evidence } as AccessInput)).toBe(false);
});

it("普通父级授权不下传，允许单帖和多层排除，拒绝空名单和无法确认的父级", async () => {
  const { authorize } = await fixture();
  const check = (allowedIds: string[], excludedIds: string[] = []) =>
    authorize({ ...request, areas: { guildId: areas.guildId, allowedIds, excludedIds } });
  expect(check(["502"])).toBe(false);
  expect(check(["501"])).toBe(false);
  expect(authorize(request)).toBe(true);
  expect(authorize({ ...request, areas: { ...areas, allowedIds: [] } })).toBe(false);
  expect(
    authorize({ ...request, areas: { ...areas, allowedIds: [], textIds: [], forumIds: ["502"] } }),
  ).toBe(false);
  expect(check(["503"])).toBe(true);
  expect(check(["504"])).toBe(false);
  expect(check([])).toBe(false);
  expect(check(["502"], ["503"])).toBe(false);
  expect(check(["503"], ["502"])).toBe(false);
  expect(check(["503"], ["501"])).toBe(false);
  expect(check(["503"], ["504"])).toBe(true);
  const { parentId: _parent, ...root } = request;
  const leaf = {
    ...root,
    proof: { ...proof, ancestorIds: [] },
    areas: { ...areas, allowedIds: ["503"] },
  };
  expect(authorize(leaf)).toBe(false);
  expect(authorize({ ...leaf, channelType: 0 })).toBe(true);
  expect(authorize({ ...leaf, channelType: 15 })).toBe(true);
  expect(authorize({ ...leaf, channelType: 1 })).toBe(false);
  expect(authorize({ ...request, channelType: 12, proof: { ...proof, canView: false } })).toBe(
    false,
  );
});

it("开发者在未授权或已排除的当前位置可开管理面板修正区域，但不能发布或开局", async () => {
  const { authorize } = await fixture({
    ...sample,
    managerRoleIds: [],
  });
  const { areas: _rules, ...entry } = request;
  const dev = { ...entry, actorId: "401", roleIds: ["202"], proof: { ...proof, actorId: "401" } };
  for (const input of [dev, { ...dev, areas: { ...areas, excludedIds: ["503"] } }]) {
    for (const op of ["admin", "areas"]) {
      expect(authorize({ ...input, op })).toBe(true);
      expect(authorize({ ...input, op, proof: { ...dev.proof, canView: false } })).toBe(false);
      expect(authorize({ ...input, op, guildId: "102" })).toBe(false);
      expect(authorize({ ...entry, op, roleIds: ["301"] })).toBe(false);
    }
    for (const op of ["publish", "create", "join", "panel", "invite"]) {
      expect(authorize({ ...input, op })).toBe(false);
    }
  }
});

it("仅已配置的本服管理组可在未设置或已排除处管理区域，发布和游戏仍须获准", async () => {
  const { authorize } = await fixture();
  for (const rules of [
    { ...areas, allowedIds: [], textIds: [] },
    { ...areas, excludedIds: ["503"] },
    { ...areas, allowedIds: ["503"], excludedIds: ["502"] },
  ]) {
    const entry = { ...request, areas: rules, roleIds: ["302"] };
    for (const op of ["admin", "areas"]) {
      expect(authorize({ ...entry, op })).toBe(true);
      expect(authorize({ ...entry, op, roleIds: ["303"] })).toBe(false);
      expect(authorize({ ...entry, op, roleIds: ["201"] })).toBe(false);
      expect(authorize({ ...entry, op, proof: { ...proof, canView: false } })).toBe(false);
    }
    for (const op of ["publish", "refresh", "remove", "create", "join", "panel", "invite"]) {
      expect(authorize({ ...entry, op, roleIds: ["302", "201"] })).toBe(false);
    }
  }
});

it("列表、快速加入、邀请及观战都按当前区域判定，缺少证明或撤组后立即拒绝", async () => {
  const { authorize } = await fixture();
  for (const op of [
    "panel",
    "game",
    "create",
    "join",
    "invite",
    "mine",
    "team",
    "teamLeave",
    "teamDisband",
    "transfer",
    "kick",
    "cancelInvite",
    "publicJoin",
    "enter",
    "help",
    "rules",
    "browse",
    "quick",
    "spectate",
  ]) {
    const entry = { ...request, op };
    expect(authorize(entry)).toBe(true);
    expect(authorize({ ...entry, roleIds: [] })).toBe(false);
    expect(authorize({ ...entry, areas: { ...areas, excludedIds: ["503"] } })).toBe(false);
    expect(authorize({ ...entry, proof: { ...proof, canView: false } })).toBe(false);
  }
});

it("选择邀请对象不等于获准投递，私信和频道都须核对收件人原帖访问权", async () => {
  const { authorize } = await fixture();
  const target = { actorId: "403", roleIds: ["201"], proof: { ...proof, actorId: "403" } };
  const send = { ...request, op: "invite", targetId: "403", target };
  expect(authorize(send)).toBe(true);
  expect(authorize({ ...request, op: "invite", targetId: "403" })).toBe(false);
  expect(authorize({ ...send, targetId: "404" })).toBe(false);
  expect(authorize({ ...send, target: { ...target, roleIds: ["301"] } })).toBe(false);
  for (const evidence of [
    undefined,
    proof,
    { ...target.proof, canView: false },
    { ...target.proof, channelId: "502" },
    { ...target.proof, guildId: "102" },
    { ...target.proof, ancestorIds: ["502", "509"] },
  ]) {
    expect(authorize({ ...send, target: { ...target, proof: evidence } } as AccessInput)).toBe(
      false,
    );
  }
});

it("私信接受只认原存证目标，链接转发、身份变化或区域收紧均不能准入", async () => {
  const { acceptsInvitation } = await fixture();
  const entry = { ...request, op: "join" };
  const invitation = { guildId: "101", channelId: "503", targetId: "402" };
  expect(acceptsInvitation(entry, invitation)).toBe(true);
  for (const patch of [{ targetId: "403" }, { guildId: "102" }, { channelId: "502" }]) {
    expect(acceptsInvitation(entry, { ...invitation, ...patch })).toBe(false);
  }
  expect(acceptsInvitation({ ...entry, roleIds: ["301"] }, invitation)).toBe(false);
  expect(
    acceptsInvitation({ ...entry, areas: { ...areas, excludedIds: ["501"] } }, invitation),
  ).toBe(false);
  expect(acceptsInvitation({ ...entry, proof: { ...proof, canView: false } }, invitation)).toBe(
    false,
  );
  expect(acceptsInvitation({ ...entry, channelType: 1 }, invitation)).toBe(false);
});
