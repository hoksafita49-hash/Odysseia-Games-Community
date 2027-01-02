import { isId } from "./config.js";
import { BotConfigurationError, type Rest, record } from "./discord-rest.js";
import type { Intent } from "./live-types.js";
import {
  adminControls,
  areaManagement,
  globalCommand,
  mysteryCommand,
  settingsCommand,
} from "./mystery/commands.js";

const definitions = [
  {
    name: "桌游",
    description: "打开游戏大厅或使用免费私人房间",
    actions: [
      ["面板", "打开游戏大厅", "panel"],
      ["创建", "选择游戏并创建免费私人房间", "create"],
      ["加入", "查看可接受的邀请", "join"],
      ["邀请", "选择要邀请的好友", "invite"],
      ["我的房间", "查看或返回自己的房间", "mine"],
      ["帮助", "查看游戏指南", "help"],
    ],
  },
  {
    name: "游戏管理",
    description: "管理本服游戏面板",
    actions: [
      ["面板", "查看本服管理面板", "admin"],
      ["发布面板", "在当前位置发布或刷新游戏面板", "publish"],
    ],
  },
] as const;

const posts = [
  ["自助开启", "帖主在当前论坛帖子开启游戏", "open"],
  ["自助关闭", "帖主关闭当前论坛帖子的自助开放", "close"],
  ["开放状态", "查看当前论坛帖子的游戏开放状态", "status"],
] as const;

type Option = {
  type: number;
  name: string;
  description: string;
  required?: boolean;
  min_value?: number;
  max_value?: number;
  choices?: readonly { name: string; value: string }[];
  options?: readonly Option[];
};

export function areaGroup(withForum: boolean): Option {
  const action = (name: string, description: string): Option => ({
    type: 1,
    name,
    description,
    options: [
      {
        type: 3,
        name: "id",
        description: "本服文字频道、论坛、帖子或子区的 Discord ID",
        required: true,
      },
    ],
  });
  return {
    type: 2,
    name: "区域",
    description: "管理本服允许使用游戏的区域",
    options: [
      action("授权", "允许在指定区域使用游戏"),
      action("移除", "移除指定区域的本级记录，按上级规则判断"),
      action("排除", "禁止在指定区域使用游戏，优先于授权"),
      action("查询", "查看指定区域的记录及实际生效状态"),
      { type: 1, name: "列表", description: "查看本服已授权或排除的区域" },
      ...(withForum ? [action("全论坛开启", "由管理组强制开启指定论坛的所有帖子")] : []),
    ],
  };
}

function sameChoices(value: unknown, expected: Option["choices"]) {
  if (value === undefined) return !expected;
  if (!Array.isArray(value) || value.length !== (expected?.length ?? 0)) return false;
  return value.every((choice: unknown, index) => {
    const want = expected?.[index];
    return (
      !!want &&
      record(choice) &&
      choice.name === want.name &&
      choice.value === want.value &&
      Object.keys(choice).every(
        (key) =>
          key === "name" ||
          key === "value" ||
          (key === "name_localizations" && choice[key] === null),
      )
    );
  });
}

// 允许 Discord 回传的空默认字段。额外参数、选项约束或陌生嵌套均不属于已知版本。
function sameOptions(value: unknown, expected: readonly Option[]): boolean {
  if (value === undefined) return expected.length === 0;
  if (!Array.isArray(value) || value.length !== expected.length) return false;
  return expected.every((want, index) => {
    const item: unknown = value[index];
    if (
      !record(item) ||
      item.type !== want.type ||
      item.name !== want.name ||
      item.min_value !== want.min_value ||
      item.max_value !== want.max_value ||
      item.description !== want.description ||
      !sameChoices(item.choices, want.choices) ||
      (item.required === undefined ? false : item.required) !== (want.required ?? false)
    )
      return false;
    for (const [key, v] of Object.entries(item)) {
      if (
        ["type", "name", "description", "required", "options", "min_value", "max_value"].includes(
          key,
        )
      )
        continue;
      if ((key === "name_localizations" || key === "description_localizations") && v === null)
        continue;
      if (key === "autocomplete" && v === false) continue;
      if (key === "choices") continue;
      return false;
    }
    return sameOptions(item.options, want.options ?? []);
  });
}

function subcommand(data: Record<string, unknown>, ids: ReadonlyMap<string, string>) {
  if (
    !isId(data.id) ||
    data.type !== 1 ||
    !Array.isArray(data.options) ||
    data.options.length !== 1
  )
    return;
  const sub: unknown = data.options[0];
  if (
    !record(sub) ||
    sub.type !== 1 ||
    sub.value !== undefined ||
    (sub.options !== undefined && (!Array.isArray(sub.options) || sub.options.length))
  )
    return;
  const parent = definitions.find(
    (d) =>
      (d.name === data.name || (d.name === "桌游" && data.name === "游戏")) &&
      ids.get(String(data.name)) === data.id,
  );
  return parent ? { parent, sub } : undefined;
}

export function postCommand(data: Record<string, unknown>, ids: ReadonlyMap<string, string>) {
  const cmd = subcommand(data, ids);
  if (cmd?.parent.name !== "桌游") return;
  if (Object.keys(cmd.sub).some((key) => !["type", "name", "options"].includes(key))) return;
  return posts.find(([name]) => name === cmd.sub.name)?.[2];
}

export function slash(
  data: Record<string, unknown>,
  ids: ReadonlyMap<string, string>,
): Intent | undefined {
  const cmd = subcommand(data, ids);
  const action = cmd?.parent.actions.find(([name]) => name === cmd.sub.name);
  return action ? { op: action[2] } : undefined;
}

// 启动只核对。显式注册时先核完所有父指令，再逐名新增或修订，永不批量替换。
export async function guildCommands(rest: Rest, app: string, guild: string, register: boolean) {
  return syncCommands(rest, app, guild, register ? "register" : "startup");
}

async function syncCommands(
  rest: Rest,
  app: string,
  guild: string,
  mode: "register" | "startup" | "verify",
): Promise<Map<string, string>> {
  if (!isId(app) || !isId(guild)) throw new BotConfigurationError("指令操作必须指定应用和服务器。");
  const path = `/applications/${app}/guilds/${guild}/commands`;
  const all = await rest("GET", path);
  const conflict = () =>
    new BotConfigurationError("本服游戏指令不完整或命名冲突，请核对后单独注册。");
  if (
    !Array.isArray(all) ||
    !all.every(record) ||
    all.some((item) => typeof item.name !== "string" || !Number.isInteger(item.type))
  )
    throw conflict();
  function owned(item: unknown, name: string) {
    return record(item) &&
      item.type === 1 &&
      item.application_id === app &&
      item.guild_id === guild &&
      item.name === name &&
      isId(item.id)
      ? item.id
      : undefined;
  }
  const plan = definitions.map(({ name, description: oldDescription, actions }) => {
    const original = actions.map(([sub, text]) => ({ type: 1, name: sub, description: text }));
    const admin = name === areaManagement.name;
    const description = admin ? areaManagement.description : oldDescription;
    const previous = admin ? [...original, areaGroup(false)] : original;
    const legacy = admin
      ? [...original, areaGroup(true)]
      : [...original, ...posts.map(([sub, text]) => ({ type: 1, name: sub, description: text }))];
    const options = admin ? areaManagement.options : original;
    const matches = all.filter((item) => item.name === name || (!admin && item.name === "游戏"));
    const current = matches[0];
    const rename = current?.name === "游戏";
    const active = rename ? "游戏" : name;
    const id = owned(current, active);
    const compatible =
      current?.description === oldDescription &&
      ((admin && sameOptions(current.options, [])) ||
        (admin && sameOptions(current.options, [...legacy, ...adminControls])) ||
        sameOptions(current.options, previous) ||
        sameOptions(current.options, legacy) ||
        (admin &&
          sameOptions(current.options, [
            ...legacy,
            ...adminControls.filter((c) => c.name !== "参数"),
          ])));
    const upgrade = rename || (!!current && !sameOptions(current.options, options));
    if (
      current &&
      (matches.length !== 1 ||
        !id ||
        all.some((c) => c !== current && c.id === id) ||
        typeof current.description !== "string" ||
        (rename && current.description !== description) ||
        (admin && !upgrade && current.description !== description) ||
        (upgrade &&
          !compatible &&
          !(
            admin &&
            current.description === oldDescription &&
            sameOptions(current.options, original)
          )))
    )
      throw conflict();
    const changed =
      !current ||
      ((current.description !== description || upgrade) && !(mode === "startup" && compatible));
    if (changed && mode !== "register") throw conflict();
    return {
      name: mode === "startup" ? active : name,
      description,
      options,
      id,
      changed,
      upgrade,
      rename,
    };
  });
  const extras = [mysteryCommand, settingsCommand, globalCommand].flatMap(
    ({ name, description, options: previous }) => {
      const settings = name === settingsCommand.name;
      const options = settings ? [] : previous;
      const mini = all.filter((row) => row.name === name);
      const current = mini[0];
      const id = owned(current, name);
      const upgrade = !!current && settings && sameOptions(current.options, previous);
      if (
        current &&
        (!id ||
          mini.length !== 1 ||
          all.some((row) => row !== current && row.id === id) ||
          current.description !== description ||
          (!sameOptions(current.options, options) && !(upgrade && mode !== "verify")))
      )
        throw conflict();
      if (!current && mode === "verify") throw conflict();
      return current || mode === "register"
        ? [
            {
              name,
              description,
              options,
              id,
              changed: !current || (upgrade && mode === "register"),
              upgrade,
              rename: false,
            },
          ]
        : [];
    },
  );
  const ids = new Map<string, string>();
  for (const item of [...plan, ...extras]) {
    const { name, description, options, id, changed, upgrade, rename } = item;
    let actual = id;
    if (changed) {
      const response = id
        ? await rest(
            "PATCH",
            `${path}/${id}`,
            upgrade
              ? {
                  ...(rename ? { name } : {}),
                  ...(name === areaManagement.name ? { description } : {}),
                  options,
                }
              : { description },
          )
        : await rest("POST", path, { type: 1, name, description, options });
      actual = owned(response, name);
      if (
        (id && actual !== id) ||
        !record(response) ||
        response.description !== description ||
        !sameOptions(response.options, options) ||
        all.some((row) => row.id === actual && row.id !== id)
      )
        throw conflict();
    }
    if (!actual || [...ids.values()].includes(actual)) throw conflict();
    ids.set(name, actual);
  }
  if (
    mode === "register" &&
    [...plan, ...extras].some((item) => item.id) &&
    [...plan, ...extras].some((item) => item.changed)
  ) {
    const verified = await syncCommands(rest, app, guild, "verify");
    for (const [name, id] of ids) if (verified.get(name) !== id) throw conflict();
  }
  return ids;
}

// 在线升级时新指令晚于 Gateway 启动。仅在首次收到缺失的全服入口时向 Discord 回读，保留已核定的旧编号。
export async function ensureManagementId(
  rest: Rest,
  app: string,
  guild: string,
  ids: ReadonlyMap<string, string>,
  data: Record<string, unknown>,
): Promise<ReadonlyMap<string, string>> {
  if (
    data.type !== 1 ||
    data.name !== globalCommand.name ||
    data.guild_id !== guild ||
    !isId(data.id) ||
    ids.has(globalCommand.name)
  )
    return ids;
  const current = await guildCommands(rest, app, guild, false);
  if (current.get(globalCommand.name) !== data.id) return ids;
  for (const [name, id] of ids) if (current.get(name) !== id) return ids;
  return current;
}
