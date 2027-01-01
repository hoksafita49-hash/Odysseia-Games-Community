import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createSSRApp, effectScope, h, nextTick, reactive } from "vue";
import { renderToString } from "vue/server-renderer";
import Invitations, {
  type InvitationAction,
  type InvitationProps,
  useInvitationDraft,
} from "../src/lobby/Invitations.vue";

const a = { id: "候选甲", name: "白露" };
const b = { id: "候选乙", name: "秋分" };
const pending = {
  ...a,
  inviteId: "发件标识",
  status: "pending",
  expiresAt: 301000,
  canCancel: true,
} as const;
const offer = {
  inviteId: "收件标识",
  game: "炸弹猫",
  inviter: "长夏",
  members: 2,
  capacity: 5,
  mode: "mixed",
  expiresAt: 301000,
} as const;
const base = { scope: "合成桌", now: 1000, inbox: [offer] };
function setup(extra: Partial<InvitationProps> = {}) {
  const props = reactive<InvitationProps>({ ...base, slots: 2, ...extra });
  const search = vi.fn<(q: string) => void>();
  const action = vi.fn<(op: InvitationAction) => void>();
  const scope = effectScope();
  onTestFinished(() => scope.stop());
  const draft = scope.run(() => useInvitationDraft(props, search, action));
  if (!draft) throw Error("邀请组件未就绪");
  return { props, draft, search, action };
}

describe("仅在本次获准范围内选人", () => {
  it("主动查询才发搜索，迟到的名单不展示，跨搜索去重并按剩余名额一次邀请", () => {
    const { props, draft, search, action } = setup();
    draft.query = "   ";
    draft.find();
    draft.query = " 白 ";
    expect(search).not.toHaveBeenCalled();
    draft.find();
    expect(search).toHaveBeenCalledExactlyOnceWith("白");
    props.results = { query: "白", players: [a, a] };
    expect(draft.results).toEqual([a]);
    draft.pick(a.id);
    draft.query = "秋";
    draft.find();
    expect(draft.results).toEqual([]);
    draft.pick(b.id);
    expect(draft.chosen).toEqual([{ ...a, query: "白" }]);
    props.results = { query: "秋", players: [b] };
    draft.pick(b.id);
    props.slots = 1;
    draft.send();
    expect(action).not.toHaveBeenCalled();
    props.slots = 2;
    draft.send();
    draft.send();
    expect(action).toHaveBeenCalledExactlyOnceWith({
      type: "invite",
      targetIds: [a.id, b.id],
      via: "web",
    });
  });

  it.each(["dm", "channel"] as const)("手选 %s 才使用该通知，忙碌和失败不补投", async (via) => {
    const { draft, props, action } = setup({
      via: ["web", via],
      results: { query: "白", players: [a] },
    });
    draft.query = "白";
    draft.find();
    draft.pick(a.id);
    draft.via = via;
    expect(action).not.toHaveBeenCalled();
    draft.send();
    props.busy = true;
    await nextTick();
    draft.send();
    props.busy = false;
    props.error = "未能送达";
    props.outgoing = [{ ...pending, status: "failed" }];
    await nextTick();
    expect(action).toHaveBeenCalledExactlyOnceWith({ type: "invite", via, targetIds: [a.id] });
    props.scope = "另一授权范围";
    expect(draft.chosen).toEqual([]);
    expect(draft.results).toEqual([]);
    expect(draft.query).toBe("");
    expect(draft.via).toBe("web");
    draft.send();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("同名结果更新冷却或撤下重邀权限时，之前选中的人不能再提交", () => {
    const { draft, props, action } = setup({ results: { query: "白", players: [a] } });
    draft.query = "白";
    draft.find();
    draft.pick(a.id);
    props.results = { query: "白", players: [{ ...a, retryAt: 61000 }] };
    draft.send();
    expect(action).not.toHaveBeenCalled();
    draft.remove(a.id);
    const retry = { ...pending, ...b, status: "declined" as const, canReinvite: true };
    props.outgoing = [retry];
    draft.pick(b.id);
    expect(draft.selected(b.id)).toBe(true);
    props.outgoing = [{ ...retry, canReinvite: false }];
    draft.send();
    expect(action).not.toHaveBeenCalled();
  });

  it("同一玩家跨搜索结果与重邀入口共用最新的权限和冷却", () => {
    const retry = { ...pending, status: "declined" as const, canReinvite: true };
    const { draft, props, action } = setup({ outgoing: [retry] });
    draft.pick(a.id);
    expect(draft.canSend).toBe(true);
    props.results = { query: "白", players: [{ ...a, retryAt: 61000 }] };
    draft.send();
    expect(action).not.toHaveBeenCalled();
    draft.remove(a.id);
    props.now = 61000;
    props.outgoing = [{ ...retry, canReinvite: false }];
    draft.query = "白";
    draft.find();
    draft.pick(a.id);
    draft.send();
    expect(action).not.toHaveBeenCalled();
  });

  it("邀请待回应时禁止再选，取消由服务器释放席位，跨渠道共享冷却", async () => {
    const { draft, props, action } = setup({ via: ["web", "dm"], slots: 0, outgoing: [pending] });
    draft.cancel(pending.inviteId);
    expect(action).toHaveBeenCalledExactlyOnceWith({ type: "cancel", inviteId: pending.inviteId });
    expect(draft.slots).toBe(0);
    await nextTick();
    props.slots = 1;
    const retry = { ...pending, status: "cancelled" as const, retryAt: 61000, canReinvite: true };
    props.outgoing = [retry];
    draft.via = "dm";
    draft.pick(a.id);
    expect(draft.chosen).toEqual([]);
    props.now = 61000;
    draft.pick(a.id);
    expect(action).toHaveBeenCalledTimes(1);
    draft.send();
    expect(action).toHaveBeenLastCalledWith({ type: "invite", targetIds: [a.id], via: "dm" });
    await nextTick();
    props.outgoing = [pending];
    await nextTick();
    expect(draft.chosen).toEqual([]);
    draft.pick(a.id);
    expect(draft.chosen).toEqual([]);
  });
});

describe("收件与换桌", () => {
  it("接受仅在当前等待桌与邀请均未变时二次确认，取消不产生离桌动作", () => {
    const { draft, props, action } = setup({ switchFrom: "原桌" });
    const id = offer.inviteId;
    draft.respond(id, true);
    expect(draft.switching).toBe(id);
    draft.switching = undefined;
    draft.respond(id, true, true);
    draft.respond(id, true);
    props.switchFrom = "其他桌";
    draft.respond(id, true, true);
    expect(action).not.toHaveBeenCalled();
    draft.respond(id, true);
    draft.respond(id, true, true);
    draft.respond(id, true, true);
    expect(action).toHaveBeenCalledExactlyOnceWith({
      type: "accept",
      inviteId: id,
      switchFrom: "其他桌",
    });
  });

  it("请求未过期才可直接接受或拒绝，进行中禁止换桌", async () => {
    const { draft, props, action } = setup({ playing: true });
    draft.respond(offer.inviteId, true);
    props.playing = false;
    draft.respond("无效邀请", true);
    expect(action).not.toHaveBeenCalled();
    draft.respond(offer.inviteId, false);
    expect(action).toHaveBeenCalledExactlyOnceWith({ type: "decline", inviteId: offer.inviteId });
    await nextTick();
    props.inbox = [{ ...offer, inviteId: "新邀请" }];
    draft.respond("新邀请", true);
    expect(action).toHaveBeenLastCalledWith({ type: "accept", inviteId: "新邀请" });
  });

  it("到期一刻不能接受、拒绝、确认换桌或取消，更不能擅自增加名额", () => {
    const { draft, props, action } = setup({ switchFrom: "原桌", slots: 0, outgoing: [pending] });
    props.now = offer.expiresAt - 1;
    draft.respond(offer.inviteId, true);
    expect(draft.left(offer.expiresAt)).toBe("0:01");
    props.now++;
    expect(draft.switching).toBeUndefined();
    draft.respond(offer.inviteId, true, true);
    draft.respond(offer.inviteId, true);
    draft.respond(offer.inviteId, false);
    draft.cancel(pending.inviteId);
    expect(draft.status(pending)).toBe("expired");
    expect(draft.slots).toBe(0);
    expect(action).not.toHaveBeenCalled();
  });
});

const render = (props: InvitationProps) =>
  renderToString(createSSRApp(() => h(Invitations, props)));

it("收件展示必要信息，昵称按文本处理，未授权发件不展示进度或标识", async () => {
  const html = await render({
    ...base,
    inbox: [{ ...offer, inviter: "<em>长夏</em>" }],
    outgoing: [pending],
  });
  for (const text of [
    "&lt;em&gt;长夏&lt;/em&gt;",
    "炸弹猫",
    "2/5 人",
    "混合桌",
    "5:00",
    "接受",
    "拒绝",
  ])
    expect(html).toContain(text);
  expect(html).not.toMatch(/<em>|发件标识|收件标识|邀请进度|白露|搜索玩家/);
  const expired = await render({ ...base, now: offer.expiresAt });
  expect(expired).toContain("已过期");
  expect(expired).not.toMatch(/接受|拒绝/);
});

it("发送失败只显示错误与真实状态，重邀需要手选，不宣称成功", async () => {
  const html = await render({
    ...base,
    via: ["web", "channel", "dm"],
    slots: 1,
    error: "私信未送达",
    outgoing: [{ ...pending, status: "failed", canReinvite: true }],
  });
  for (const text of [
    "还可邀请 1 人",
    "仅游戏内",
    "频道点名",
    "私信未送达",
    "发送失败",
    "重新邀请",
  ])
    expect(html).toContain(text);
  expect(html).not.toMatch(/已发送|发送成功|已送达/);
});

it("缺省只显示游戏内通知，显式空列表关闭发件，其他组合仅渲染获准渠道", async () => {
  const form = { ...base, slots: 1 };
  const defaults = await render(form);
  expect(defaults).toContain("仅游戏内");
  expect(defaults).not.toMatch(/频道|私信/);
  const none = await render({ ...form, via: [], outgoing: [pending] });
  expect(none).not.toMatch(/仅游戏内|频道|私信|发送邀请|搜索可邀请/);
  expect(none).toContain("取消邀请");
  expect(none).toContain("接受");
  const dm = await render({ ...form, via: ["dm", "dm"] });
  expect(dm.match(/type="radio"/g)).toHaveLength(1);
  expect(dm).toContain("私信");
  expect(dm).not.toMatch(/频道|仅游戏内| checked/);
  const channel = await render({ ...form, via: ["web", "channel"] });
  expect(channel).toContain("频道点名");
  expect(channel).not.toContain("私信");
});

it("只开放外部渠道时须手选，撤权后不改投，重新开放不复选", () => {
  const { props, draft, action } = setup({ via: ["dm"], results: { query: "白", players: [a] } });
  draft.query = "白";
  draft.find();
  draft.pick(a.id);
  draft.send();
  expect(action).not.toHaveBeenCalled();
  draft.via = "dm";
  expect(draft.canSend).toBe(true);
  props.via = ["web"];
  draft.send();
  props.via = ["web", "dm"];
  draft.send();
  expect(action).not.toHaveBeenCalled();
  draft.via = "channel";
  draft.send();
  expect(action).not.toHaveBeenCalled();
  draft.via = "web";
  draft.send();
  expect(action).toHaveBeenCalledExactlyOnceWith({ type: "invite", targetIds: [a.id], via: "web" });
});
