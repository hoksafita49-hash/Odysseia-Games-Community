import { isAbsolute } from "node:path";
import { isId } from "./config.js";
import { directInvite } from "./delivery.js";
import { BotConfigurationError, discordRest, record } from "./discord-rest.js";
import { connectGateway, type State } from "./gateway.js";
import { guildCommands } from "./guild-commands.js";
import { liveInteractions } from "./live-interactions.js";
import type { BotPorts } from "./live-types.js";

export type * from "./live-types.js";
export { BotConfigurationError };

// 仅供受保护的进程入口显式装配。导入、构造、离线预览均不登录，也不注册指令。
export function createGuildBot<Result>(config: BotPorts<Result>, token: string) {
  if (
    !isId(config?.applicationId) ||
    !Array.isArray(config.enabledGames) ||
    !token ||
    /\s/.test(token)
  )
    throw new BotConfigurationError("请核对应用和运行配置。");
  const ports = Object.freeze({ ...config, enabledGames: [...config.enabledGames] });
  const { applicationId: app, guildId, origin, panelDirectory } = ports;
  function check() {
    if (
      !isId(guildId) ||
      ports.allowsGuild(guildId) !== true ||
      !isAbsolute(panelDirectory) ||
      !/^https:\/\//.test(origin) ||
      !URL.canParse(origin) ||
      new URL(origin).origin !== origin
    )
      throw new BotConfigurationError("请核对正式服、游戏站点和运行目录。");
  }
  check();
  const stop = new AbortController();
  const rest = discordRest(token, fetch, stop.signal);
  let state: State = "stopped";
  let notify: ((next: State) => void) | undefined;
  let shutdown: Promise<void> | undefined;
  let busy = false;
  let failures = 0;
  const pending = new Set<Promise<unknown>>();
  function track<T>(task: Promise<T>) {
    pending.add(task);
    const done = () => pending.delete(task);
    void task.then(done, done);
    return task;
  }
  function update(next: State) {
    state = next;
    notify?.(next);
  }
  async function drain() {
    // 停机时立即关闭入口，等工作和连接都收尽后才发停止通知。
    state = "blocked";
    stop.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("无法确认 Bot 已停止。")), 10000);
    });
    try {
      while (pending.size) await Promise.race([Promise.allSettled(pending), limit]);
    } catch (error) {
      update("blocked");
      throw error;
    } finally {
      clearTimeout(timer);
    }
    update("stopped");
  }
  async function prepare(register: boolean, report?: (next: State) => void) {
    check();
    if (busy || state !== "stopped" || stop.signal.aborted)
      throw Error("请勿重复启动或在线变更指令。");
    busy = true;
    try {
      const commands = await guildCommands(rest, app, guildId, register);
      stop.signal.throwIfAborted();
      if (register) return;
      const route = liveInteractions(ports, rest, commands, stop.signal, track);
      notify = report;
      connectGateway(
        app,
        token,
        (event) => {
          if (stop.signal.aborted || !record(event) || event.application_id !== app) return;
          if (event.guild_id === undefined) {
            // 私信只认已核实的原邀请卡，不能从消息内容推断来源。
            const dm = directInvite(event, app);
            if (!dm || !isId(event.channel_id) || !route.ownsDirect(dm, event.channel_id)) return;
          } else if (
            event.guild_id !== guildId ||
            (event.context !== undefined && event.context !== 0) ||
            [event.channel, event.message, event.data].some(
              (value) =>
                record(value) && value.guild_id !== undefined && value.guild_id !== guildId,
            )
          )
            return;
          track(
            route(event).catch(() => {
              failures++;
            }),
          );
        },
        update,
        stop.signal,
        track,
      );
    } finally {
      busy = false;
    }
  }
  return {
    register: () => track(prepare(true)),
    start: (report?: (next: State) => void) => track(prepare(false, report)),
    status: () => ({ state, failures }),
    stop() {
      shutdown ??= drain();
      return shutdown;
    },
  };
}
