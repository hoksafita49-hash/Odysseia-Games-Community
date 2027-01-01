import { readFileSync } from "node:fs";
import { type FileHandle, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  type AccessInput,
  type AreaRules,
  allowsGuild,
  areaAllowed,
  authorize,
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
      Object.keys(data).length !== 4
    )
      throw invalid();
    const { allowedIds, excludedIds } = data;
    const all = [...allowedIds, ...excludedIds];
    if (new Set(all).size !== all.length) throw invalid();
    return { guildId, allowedIds, excludedIds };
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

  async function edit(channelId: string, action: AreaAction) {
    if (action !== "allow" && action !== "exclude" && action !== "remove")
      throw Error("区域操作无效。");
    const desired = action === "remove" ? "unset" : action;
    const previous = await read();
    if (directRule(previous, channelId) === desired) return { rules: previous, changed: false };
    // 首次读取仅跳过无变化的操作。需要写入时独占临时文件，重读最新快照再决定。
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
        if (directRule(current, channelId) === desired) return { rules: current, changed: false };
        const allowedIds = current.allowedIds.filter((id) => id !== channelId);
        const excludedIds = current.excludedIds.filter((id) => id !== channelId);
        if (action === "allow") allowedIds.push(channelId);
        if (action === "exclude") excludedIds.push(channelId);
        next = { guildId, allowedIds, excludedIds };
        await handle.writeFile(`${JSON.stringify({ applicationId, ...next })}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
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
    return (await edit(entry.channelId, action)).rules;
  }

  // 入口证明只绑定交互位置。另按请求的原始字符串 ID 核准目标与父级，不能改写入口证明。
  async function manage(
    entry: Entry,
    action: AreaOperation,
    targetId: string,
    target: unknown,
    parent?: unknown,
  ): Promise<AreaStatus> {
    checkManager(entry);
    const area = describeArea(guildId, targetId, target, parent);
    if (action === "read") return areaStatus(await read(), area, action, false);
    const { rules, changed } = await edit(area.id, action);
    return areaStatus(rules, area, action, changed);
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
  return { read, authorize: check, update, manage, allowed };
}
