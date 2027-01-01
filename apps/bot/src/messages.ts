import type { InviteLocator, LoginSuccess } from "@odysseia/core";
import { approvedOrigin, type BotConfig } from "./config.js";

const actions = {
  match: "快速匹配",
  resume: "返回对局",
  create: "创建房间",
  join: "加入房间",
  invite: "邀请好友",
  profile: "我的资料",
  coins: "我的金币",
};
export type Action = keyof typeof actions;
export type Layout = "album" | "compact";

const rooms = ["create", "join", "invite"] as const;
const shortcuts = ["match", "resume", ...rooms, "profile", "coins"] as const;
const footer = Object.freeze({ text: "Odysseia Games  ·  离线样例" });

function web(config: BotConfig, path: LoginSuccess["returnTo"]) {
  return new URL(path, approvedOrigin(config.origin));
}

function link(label: string, url: URL) {
  return { type: 2, style: 5, label, url: url.href } as const;
}

const buttonId = (action: Action) => `album:1:${action}`;
function button(action: Action, style: 1 | 2 = 2) {
  return { type: 2, style, label: actions[action], custom_id: buttonId(action) } as const;
}

function menu(id: Layout, placeholder: string, choices: readonly Action[]) {
  return {
    type: 3,
    custom_id: `${id}:1:menu`,
    placeholder,
    min_values: 1,
    max_values: 1,
    options: choices.map((value) => ({ label: actions[value], value })),
  } as const;
}
type Button = ReturnType<typeof button | typeof link>;
function row(...components: Button[] | [ReturnType<typeof menu>]) {
  return { type: 1, components } as const;
}

export function panel(config: BotConfig, layout: Layout = "album") {
  const home = link("进入大厅", web(config, "/"));
  const album = layout === "album";
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        color: 0x125842,
        title: "游戏大厅",
        description: album
          ? "选一桌，和大家一起玩。\n**初次来？** 大厅有六种玩法，可选免费休闲局。\n**刚离开？** 选「返回对局」找回原桌。"
          : "进大厅选游戏，或用菜单找桌、返回对局。",
        footer,
      },
    ],
    components: album
      ? [
          row(home, button("match", 1), button("resume")),
          row(menu(layout, "房间 · 创建、加入或邀请好友", rooms)),
          row(button("profile"), button("coins")),
        ]
      : [row(home), row(menu(layout, "快捷操作 · 房间与我的信息", shortcuts))],
  };
}

// 只从当前版式实际发出的控件反查动作，拒绝跨菜单、旧版本和多选注入。
export function actionFor(
  message: ReturnType<typeof panel>,
  data: { component_type: number; custom_id: string; values?: readonly string[] },
): Action | undefined {
  for (const { components } of message.components) {
    for (const item of components) {
      if (
        !("custom_id" in item) ||
        item.custom_id !== data.custom_id ||
        item.type !== data.component_type
      )
        continue;
      if (item.type === 2 && data.values === undefined) {
        return shortcuts.find((action) => item.custom_id === buttonId(action));
      }
      if (item.type === 3 && Array.isArray(data.values) && data.values.length === 1) {
        return item.options.find((option) => option.value === data.values?.[0])?.value;
      }
    }
  }
  return undefined;
}

export function inviteCard(config: BotConfig, locator: InviteLocator["locator"]) {
  // 按 Web v1 约定传递定位值，前端清理片段，再向服务端核验。
  if (typeof locator !== "string" || !/^[A-Za-z0-9_-]{22,128}$/.test(locator)) {
    throw Error("邀请定位格式无效。");
  }
  const target = web(config, "/invite");
  target.hash = `locator=${locator}`;
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        color: 0x92702d,
        title: "房间邀请",
        description:
          "有人邀你同桌。\n网页核验通过且有空位时，你可能直接入席。\n入席后不会自动准备，请自行点击「准备」。",
        footer,
      },
    ],
    components: [row(link("接受邀请", target), link("进入大厅", web(config, "/")))],
  };
}

// 慢查询的首次确认样例。后续只能编辑这条私密响应，不更新频道面板。
export function deferPrivate() {
  return { type: 5, data: { flags: 64 } } as const;
}

export function privateReply(content: string, config?: BotConfig) {
  return {
    type: 4,
    data: {
      flags: 64,
      allowed_mentions: { parse: [] },
      content,
      components: config ? [row(link("返回大厅", web(config, "/")))] : [],
    },
  } as const;
}

export function unavailableInvite(config: BotConfig) {
  return privateReply("邀请不可用或无权加入\n请联系邀请人确认访问资格并索取新链接。", config);
}

export function previewAction(action: Action, config: BotConfig) {
  const hint = {
    match: "请先在大厅选择玩法。本次没有排队。",
    resume: "请在大厅登录后核验原席。本次没有恢复对局。",
    create: "请在大厅选择玩法与房间设置。本次没有建房。",
    join: "请在网页中使用邀请，勿将房间口令发到频道。",
    invite: "后续可在房间内生成邀请。本次没有发送消息。",
    profile: "仅你可见。资料查询尚未接入，请通过大厅完成登录。",
    coins: "仅你可见。金币查询尚未接入，本次没有发放或扣除金币。",
  };
  return privateReply(`【离线样例 · ${actions[action]}】\n${hint[action]}`, config);
}
