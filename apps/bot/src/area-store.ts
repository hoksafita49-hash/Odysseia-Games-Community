import { readFileSync } from "node:fs";
import { type FileHandle, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  type AccessInput,
  type AreaRules,
  allowsGuild,
  areaAllowed,
  authorize,
  authorizedIds,
  postMember,
  validAreas,
} from "./access.js";
import {
  type AreaOperation,
  type AreaStatus,
  areaStatus,
  describeArea,
  directRule,
} from "./area-directory.js";
import { isId } from "./config.js";
import { tablePolicy } from "./mystery/access-file.js";

export type AreaAction = Exclude<AreaOperation, "read">;
type Entry = Omit<AccessInput, "areas">;

// 与常驻面板共用受保护目录。应用 ID 仅隔离文件，不参与玩家或管理身份判定。
export function areaStore(directory: string, applicationId: string, guildId: string) {
  if (!directory.trim() || !isId(applicationId) || !allowsGuild(guildId))
    throw Error("未指定有效的正式服或应用。");
  const file = join(directory, `${applicationId}-${guildId}.areas.json`);
  const pending = `${file}.tmp`;
  const invalid = () => Error("区域记录不可用，暂停相关操作。");

  async function read(): Promise<AreaRules> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return { guildId, allowedIds: [], excludedIds: [] };
      throw invalid();
    }
    return parse(text);
  }

  function parse(text: string): AreaRules {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw invalid();
    }
    if (
      !validAreas(data, guildId) ||
      !("applicationId" in data) ||
      data.applicationId !== applicationId ||
      Object.keys(data).some(
        (k) =>
          ![
            "applicationId",
            "guildId",
            "allowedIds",
            "excludedIds",
            "ownerIds",
            "textIds",
            "forumIds",
          ].includes(k),
      )
    )
      throw invalid();
    const { applicationId: _, ...rules } = data;
    const all = [...authorizedIds(data), ...data.excludedIds];
    if (new Set(all).size !== all.length) throw invalid();
    return rules;
  }

  async function check(entry: Entry): Promise<boolean> {
    if (entry.guildId !== guildId) return false;
    try {
      return authorize({ ...entry, areas: await read() });
    } catch {
      return false;
    }
  }

  function checkManager(entry: Entry) {
    if (
      entry.guildId !== guildId ||
      (entry.op !== "admin" && entry.op !== "areas") ||
      !authorize(entry)
    )
      throw Error("无法管理本服区域。");
  }

  type Change = AreaAction | "allowText" | "owner" | "close" | "text";
  async function edit(channelId: string, action: Change, parentId?: string, signal?: AbortSignal) {
    const key = {
      allowText: "textIds",
      allow: "allowedIds",
      exclude: "excludedIds",
      owner: "ownerIds",
      forum: "forumIds",
      text: "textIds",
      remove: null,
      close: null,
    } as const;
    if (!Object.hasOwn(key, action)) throw invalid();
    function modify(current: AreaRules): AreaRules {
      const rule = directRule(current, channelId);
      if (action === "owner" || action === "close") {
        if (
          !parentId ||
          current.excludedIds.includes(parentId) ||
          current.forumIds?.includes(parentId) ||
          (rule !== "unset" && rule !== "owner")
        )
          return current;
      }
      if (action === "text" && !current.allowedIds.includes(channelId)) return current;
      const group = key[action];
      if (group ? current[group]?.includes(channelId) : rule === "unset") return current;
      const next = { ...current };
      for (const k of ["allowedIds", "excludedIds", "ownerIds", "forumIds", "textIds"] as const) {
        const list = (current[k] ?? []).filter((x) => x !== channelId);
        if (group === k) list.push(channelId);
        if (list.length || k === "allowedIds" || k === "excludedIds") next[k] = list;
        else delete next[k];
      }
      return next;
    }
    const previous = await read();
    if (modify(previous) === previous) return { rules: previous, changed: false };
    // 所有来源共用同一独占写锁，锁内重查上级排除和管理覆盖。
    let handle: FileHandle;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      handle = await open(pending, "wx", 0o600);
    } catch {
      throw invalid();
    }
    let committed = false;
    try {
      let next: AreaRules;
      try {
        const current = await read();
        next = modify(current);
        if (current === next) return { rules: current, changed: false };
        signal?.throwIfAborted();
        await handle.writeFile(`${JSON.stringify({ applicationId, ...next })}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      signal?.throwIfAborted();
      await rename(pending, file);
      committed = true;
      return { rules: next, changed: true };
    } catch {
      throw invalid();
    } finally {
      if (!committed) await unlink(pending).catch(() => {});
    }
  }

  async function update(entry: Entry, action: AreaAction): Promise<AreaRules> {
    checkManager(entry);
    if (
      !["allow", "exclude", "remove", "forum"].includes(action) ||
      (action === "forum" && entry.channelType !== 15)
    )
      throw invalid();
    return (
      await edit(
        entry.channelId,
        action === "allow" && entry.channelType === 0 ? "allowText" : action,
      )
    ).rules;
  }

  // 入口证明只绑定交互位置。另按请求的原始字符串 ID 核准目标与父级，不能改写入口证明。
  async function manage(
    entry: Entry,
    action: AreaOperation,
    targetId: string,
    target: unknown,
    parent?: unknown,
    localOnly = false,
  ): Promise<AreaStatus> {
    checkManager(entry);
    const area = describeArea(guildId, targetId, target, parent);
    if (action === "read")
      return areaStatus(
        await read(),
        area,
        action,
        false,
        !area.parentId || tableAllowed.canInherit(area.parentId),
      );
    if (!["allow", "exclude", "remove", "forum"].includes(action)) throw invalid();
    if (action === "forum" && area.kind !== "forum") throw Error("请选择论坛频道。");
    const { rules, changed } = await edit(
      area.id,
      action === "allow" && !localOnly && area.kind === "text" ? "allowText" : action,
    );
    return areaStatus(
      rules,
      area,
      action,
      changed,
      !area.parentId || tableAllowed.canInherit(area.parentId),
    );
  }

  // 仅在发放和兑换 Discord 入口时核对原子替换后的同一份配置，不在对局或恢复时读盘。
  function allowed(channelId: string, parentId?: string) {
    try {
      return areaAllowed(
        parse(readFileSync(file, "utf8")),
        parentId ? [channelId, parentId] : [channelId],
      );
    } catch {
      return false;
    }
  }
  const tableAllowed = tablePolicy(directory, allowed, guildId);
  async function classifyText(parent: unknown, parentId: string) {
    if (describeArea(guildId, parentId, parent).kind !== "text") throw invalid();
    // 管理中心选择“仅当前区域”时，禁止将直接授权自动扩展至子区。
    if (!tableAllowed.canInherit(parentId)) return read();
    return (await edit(parentId, "text")).rules;
  }
  async function post(
    entry: Entry,
    action: "open" | "close" | "status",
    target: unknown,
    parent: unknown,
    signal: AbortSignal,
  ) {
    const area = describeArea(guildId, entry.channelId, target, parent);
    signal.throwIfAborted();
    if (
      !["open", "close", "status"].includes(action) ||
      !area.parentId ||
      entry.guildId !== guildId ||
      (area.kind !== "post" && area.kind !== "thread") ||
      area.parentId !== entry.parentId ||
      !postMember(entry, action !== "status") ||
      !target ||
      typeof target !== "object" ||
      !("type" in target) ||
      target.type !== entry.channelType ||
      !("owner_id" in target) ||
      !isId(target.owner_id)
    )
      throw invalid();
    const owner = target.owner_id === entry.actorId;
    if (action !== "status" && !owner) throw invalid();
    const { rules, changed } =
      action === "status"
        ? { rules: await read(), changed: false }
        : await edit(area.id, action === "open" ? "owner" : "close", area.parentId, signal);
    return {
      ...areaStatus(rules, area, "read", changed, tableAllowed.canInherit(area.parentId)),
      owner,
      forced:
        rules.forumIds?.includes(area.parentId) === true ||
        (tableAllowed.canInherit(area.parentId) &&
          area.kind === "thread" &&
          directRule(rules, area.parentId) === "allow"),
    };
  }
  return {
    read,
    authorize: check,
    update,
    manage,
    allowed,
    post,
    classifyText,
    tableAllowed,
  };
}
