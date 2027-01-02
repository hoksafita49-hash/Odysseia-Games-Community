import { record } from "../discord-rest.js";
import type { GameKey } from "./access.js";
import { parameterChoices } from "./parameters.js";

export const names: Record<GameKey | "mystery", string> = {
  mute: "自刎归天",
  name: "取名字好麻烦",
  duel: "死斗",
  devil: "恶魔轮盘",
  pressure: "加压轮盘",
  x1: "中国象棋",
  d1: "斗地主",
  m1: "大众麻将",
  m2: "四川麻将",
  fuse: "炸弹猫",
  fog: "骗子酒馆",
  fh5: "烽火三国",
  fh8: "烽火三国八人",
  mystery: "全部小游戏",
};
function arg(
  name: string,
  description: string,
  required = true,
  type = 3,
  range?: [number, number],
  choices?: typeof parameterChoices,
) {
  return {
    type,
    name,
    description,
    required,
    ...(range ? { min_value: range[0], max_value: range[1] } : {}),
    ...(choices ? { choices } : {}),
  };
}
function sub(name: string, description: string, ...options: ReturnType<typeof arg>[]) {
  return { type: 1, name, description, ...(options.length ? { options } : {}) };
}
const opponent = arg("对手", "留空公开招募", false, 6);
export const mysteryCommand = {
  name: "神秘小游戏",
  description: "在 Discord 内直接游玩或私下查询成绩",
  options: [
    sub(names.mute, "自愿禁言 5 至 60 分钟", arg("时间", "整数分钟，默认 5", false, 4, [5, 60])),
    sub(names.name, "从本服昵称库随机改名，不自动恢复"),
    sub(names.duel, "招募一位对手猜拳，败者禁言或改名", opponent),
    sub(names.devil, "与一位对手进行道具博弈，败者禁言或改名", opponent),
    sub(names.pressure, "三至六人轮盘，中弹禁言，主动退出会锁定小丑昵称"),
    sub("战绩", "私下查看战绩和称号", arg("成员", "默认本人", false, 6)),
    sub("排行榜", "私下查看历史榜和自己的排名"),
    sub("统计", "查看全服多人小游戏统计"),
    sub("帮助", "了解参与、惩罚、冷却及管理规则"),
  ],
};
const areaId = arg("区域id", "目标频道或论坛的数字 ID");
export const areaManagement = {
  name: "游戏管理",
  description: "设置或查看指定区域的游戏，禁止游玩或解除禁止",
  options: [
    sub("设置", "设置文字频道或论坛开放的游戏和冷却", areaId),
    sub(
      "关闭",
      "禁止指定区域及下属帖子或子区游玩",
      arg("区域id", "要禁止的频道、论坛、帖子或子区 ID"),
    ),
    sub(
      "开启",
      "解除指定区域的禁止，保留原来的开放设置",
      arg("区域id", "要解除禁止的频道、论坛、帖子或子区 ID"),
    ),
    sub("查看", "查看指定区域的游戏开放情况", arg("区域id", "要查看的频道、论坛、帖子或子区 ID")),
  ],
};
export const globalCommand = {
  name: "全服游戏管理",
  description: "管理全服游戏限制、默认冷却、常驻面板、昵称、统计及开发者设置",
  options: [],
};
const category = arg("类别", "网页桌游、神秘小游戏或两类全部");
const zone = arg("区域", "目标频道或帖子 ID，省略为当前位置，全服请输入全服", false);
// 旧指令结构用于原地升级时校验归属，不再注册旧子指令。
function controls(manager: boolean) {
  const loc = manager ? [zone] : [];
  return [
    sub("开启", "开放指定游戏大类", category, ...loc),
    sub("关闭", "关闭大类并清理相应招募，已开局不受影响", category, ...loc),
    ...(manager ? [sub("继承", "撤销本级大类覆盖", category, ...loc)] : []),
    sub(
      "单款设置",
      "设置单款游戏",
      arg("游戏", "完整的游戏名"),
      arg("操作", "开启、关闭或继承"),
      ...loc,
    ),
    sub(
      "冷却设置",
      "设置小游戏冷却",
      arg("游戏", "全部小游戏或单款小游戏名"),
      arg("分钟", "0 至 1440，留空恢复继承", false, 4, [0, 1440]),
      ...loc,
    ),
    sub("开放状态", "查看游戏开关与冷却", ...loc),
    ...(!manager ? [sub("发布面板", "发布或刷新本帖的网页桌游常驻面板")] : []),
    sub("删除面板", "仅删除已绑定的网页桌游面板", ...loc),
    sub("解散招募", "仅解散未开始的招募", category, ...loc),
  ];
}
export const settingsCommand = {
  name: "游戏设置",
  description: "管理自己创建的论坛帖子或子区",
  options: controls(false),
};
export const adminControls = [
  ...controls(true),
  sub(
    "昵称库",
    "管理本服随机昵称库",
    arg("操作", "查看、添加、批量添加、删除或批量删除"),
    arg("昵称", "多个名字用逗号或换行分隔", false),
    arg("页码", "从 1 起", false, 4),
  ),
  sub("运行统计", "查看游戏运行和统计信息"),
  sub("重置战绩", "开发者重置三项多人战绩和称号", arg("确认", "输入 确认重置全服战绩")),
  sub(
    "参数",
    "仅开发者查看或修改多人小游戏参数，仅对新开局生效",
    arg("项目", "不填参数时查看当前设置", false, 3, undefined, parameterChoices),
    arg("数值", "整数，秒数 1～3600，分钟数 1～60", false, 4, [1, 3600]),
  ),
];
export function parseMystery(data: Record<string, unknown>) {
  if (
    data.type === 1 &&
    (data.name === globalCommand.name || data.name === settingsCommand.name) &&
    (data.options === undefined || (Array.isArray(data.options) && data.options.length === 0))
  )
    return { name: "首页", values: {} as Record<string, string> };
  if (data.type !== 1 || !Array.isArray(data.options) || data.options.length !== 1) return;
  const item: unknown = data.options[0];
  if (!record(item) || item.type !== 1) return;
  if (item.value !== undefined) return;
  const list =
    data.name === mysteryCommand.name
      ? mysteryCommand.options
      : data.name === areaManagement.name
        ? areaManagement.options
        : [];
  const cmd = list.find((c) => c.name === item.name);
  const args = item.options ?? [];
  if (!cmd || !Array.isArray(args)) return;
  const values: Record<string, string> = Object.create(null);
  for (const a of args) {
    if (!record(a) || typeof a.name !== "string" || Object.hasOwn(values, a.name)) return;
    const spec = cmd.options?.find((o) => o.name === a.name);
    if (
      !spec ||
      spec.type !== a.type ||
      (spec.type === 4 ? !Number.isSafeInteger(a.value) : typeof a.value !== "string")
    )
      return;
    if (
      spec.min_value !== undefined &&
      (Number(a.value) < spec.min_value || Number(a.value) > Number(spec.max_value))
    )
      return;
    if (spec.choices && !spec.choices.some((c) => c.value === a.value)) return;
    values[a.name] = String(a.value);
  }
  if (cmd.options?.some((o) => o.required && !values[o.name])) return;
  return { name: cmd.name, values };
}
