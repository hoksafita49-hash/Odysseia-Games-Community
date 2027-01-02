import { notice } from "./appearance.js";
import { areaAction } from "./area-panel.js";
import { sourceLine } from "./cards.js";
import { isId } from "./config.js";
import { deliverBatch, directArea, directInvite, directSwitch } from "./delivery.js";
import { type Rest, record } from "./discord-rest.js";
import { ensureManagementId, postCommand, slash } from "./guild-commands.js";
import { createReplayGuard } from "./interactions.js";
import { invitationCleanup } from "./invitation-cleanup.js";
import type { Authorization, BotPorts, ComponentData, Intent, Message } from "./live-types.js";
import { decodeLobby, games, hasFenghuo, invitees, isFenghuo, matchesGame } from "./lobby.js";
import { deferPrivate } from "./messages.js";
import { parseMystery } from "./mystery/commands.js";
import { mystery, mysteryPolicy } from "./mystery/runtime.js";
import { tableControls } from "./mystery/table.js";
import { panelBinding } from "./panel-binding.js";
import { postButton } from "./post-interactions.js";
import { currentRoles, interactionArea, targetProof } from "./proof.js";
import { recruitment } from "./recruitment.js";
import { cardAction, offer, targeted } from "./target-card.js";
import { isTeamId, teamPanels, validTeam } from "./team-panels.js";
import { changedWatch, watchEntry, watchSetting } from "./watch.js";

const expired = "此入口已失效，请重新打开游戏面板。";
const unavailable = "暂时无法确认结果，请稍后查看「我的房间」。";
const denied = "请在获准区域使用，并确认你有此操作的资格。";
const teamControls = new Set(["team", "teamLeave", "teamDisband", "enter"]);
const changesTeam = new Set([
  "join",
  "quick",
  "publicJoin",
  "inviteMany",
  "cancelInvite",
  "transfer",
  "kick",
  "recruit",
  "publishRoom",
  "stopPublic",
  "withdraw",
  "lock",
  "unlock",
  "openWatch",
  "closeWatch",
]);
const returnsTeam = new Set(["create", "team", "enter", "mine", ...changesTeam]);
const controls = new Set([
  "panel",
  "game",
  "create",
  "join",
  "invite",
  "mine",
  "help",
  "rules",
  ...teamControls,
]);

// 只认本人收到的最近一次确认页中的原生用户选择器。按钮不携带名单，后端不接受单击即发。
function chosen(rows: readonly unknown[], button: string, actor: string) {
  const pick = button.replace(/^og:p:(channel|dm):/, "og:p:pick:");
  for (const row of rows) {
    if (!record(row) || row.type !== 1 || !Array.isArray(row.components)) continue;
    for (const selector of row.components) {
      if (
        !record(selector) ||
        selector.type !== 5 ||
        selector.custom_id !== pick ||
        selector.disabled ||
        !Array.isArray(selector.default_values) ||
        typeof selector.max_values !== "number" ||
        !Number.isInteger(selector.max_values) ||
        selector.max_values > games.fh8[2] - 1
      )
        continue;
      const selection = selector.default_values.map((item: unknown) =>
        record(item) && item.type === "user" ? item.id : null,
      );
      if (invitees(selection, selector.max_values) && !selection.includes(actor)) return selection;
    }
  }
  return;
}

function component(
  data: Record<string, unknown>,
  message: Record<string, unknown>,
  actor: string,
): ComponentData | undefined {
  const { custom_id, component_type, values } = data;
  if (
    typeof custom_id !== "string" ||
    !custom_id ||
    custom_id.length > 100 ||
    !Array.isArray(message.components)
  )
    return;
  for (const row of message.components) {
    if (!record(row) || row.type !== 1 || !Array.isArray(row.components)) continue;
    const item: unknown = row.components.find(
      (v: unknown) => record(v) && v.type === component_type && v.custom_id === custom_id,
    );
    if (!record(item) || item.disabled) continue;
    if (component_type === 2 && values === undefined) {
      if (/^og:p:(channel|dm):/.test(custom_id)) {
        const selection = chosen(message.components, custom_id, actor);
        if (!selection) return;
        return { component_type, custom_id, selection };
      }
      return { component_type, custom_id };
    }
    if (component_type === 5 && custom_id.startsWith("og:p:pick:")) {
      if (
        typeof item.max_values !== "number" ||
        !Number.isInteger(item.max_values) ||
        item.max_values > games.fh8[2] - 1 ||
        !invitees(values, item.max_values) ||
        values.includes(actor) ||
        !record(data.resolved)
      )
        return;
      const { users, members } = data.resolved;
      if (!record(users) || !record(members)) return;
      for (const id of values) {
        const user = users[id],
          member = members[id];
        if (!record(user) || user.id !== id || user.bot || !record(member) || member.pending)
          return;
      }
      return { component_type, custom_id, values };
    }
    if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== "string") return;
    const value = values[0];
    if (
      component_type === 3 &&
      Array.isArray(item.options) &&
      item.options.some((o: unknown) => record(o) && o.value === value)
    )
      return { component_type, custom_id, values: [value] };
    if (component_type === 5 && isId(value) && value !== actor && record(data.resolved)) {
      const { users, members } = data.resolved;
      const user = record(users) ? users[value] : undefined;
      if (
        record(user) &&
        user.id === value &&
        !user.bot &&
        record(members) &&
        record(members[value])
      )
        return { component_type, custom_id, values: [value] };
    }
  }
  return undefined;
}

function cleanIntent(intent: Intent | null | undefined, input: ComponentData): Intent | undefined {
  if (!intent || !controls.has(intent.op) || intent.op === "teamDisband") return;
  const target = input.component_type === 5 ? input.values?.[0] : undefined;
  if (
    (target && intent.op !== "invite") ||
    (teamControls.has(intent.op) && !isTeamId(intent.teamId)) ||
    (intent.teamId !== undefined &&
      (!isTeamId(intent.teamId) || (!teamControls.has(intent.op) && intent.op !== "invite"))) ||
    (intent.targetId !== undefined && intent.targetId !== target)
  )
    return;
  return {
    op: intent.op,
    ...(intent.game ? { game: intent.game } : {}),
    ...(intent.op === "game" && intent.preview ? { preview: intent.preview } : {}),
    ...(intent.op === "team" &&
    intent.view === "disband" &&
    input.custom_id ===
      `og:team:teamDisband:${intent.teamId}${isFenghuo(intent.game) ? `:${intent.game}` : ""}`
      ? { view: "disband" as const }
      : {}),
    ...(intent.teamId ? { teamId: intent.teamId } : {}),
    ...(target ? { targetId: target } : {}),
  };
}

// 渲染器不能覆盖私密标记、指定其他收件人、带出任意跳转或触发提及。
export function payload(message: Message, origin: string, link?: string) {
  if (link !== undefined) {
    const url = new URL(link);
    if (url.origin !== origin || url.protocol !== "https:" || url.username || url.password)
      throw Error();
  }
  const { content, embeds, components } = message;
  const safe = {
    content,
    embeds: embeds?.map((item) => (record(item) ? { ...item } : item)),
    components,
    allowed_mentions: { parse: [] },
  };
  return JSON.parse(
    JSON.stringify(safe, function (key, value: unknown) {
      if (key === "url") {
        if (!link || value !== link || this.type !== 2 || this.style !== 5) throw Error();
      } else if (typeof value === "string") {
        // 仅在顶层嵌入说明中豁免一整行本次构建的源码声明，原样发送，余下文字仍须逐项检查。
        const text =
          key === "description" && sourceLine && safe.embeds?.includes(this)
            ? `\n${value}\n`.replace(`\n${sourceLine}\n`, "\n")
            : value;
        if (/https?:|discord:|#locator=/i.test(text)) throw Error();
      }
      return value;
    }),
  ) as Message;
}

export function liveInteractions<Result>(
  ports: BotPorts<Result>,
  rest: Rest,
  ids: ReadonlyMap<string, string>,
  stop: AbortSignal,
  track?: (task: Promise<unknown>) => void,
) {
  const { applicationId: app, guildId: guild } = ports;
  let commandIds = ids;
  const guard = createReplayGuard();
  const panels = panelBinding(ports.panelDirectory, app, guild, rest, ports.banner);
  const offers = recruitment(ports, rest, stop, track);
  const authorization = mysteryPolicy(guild);
  const mini =
    ports.tableAreas && authorization
      ? mystery(
          ports.panelDirectory,
          app,
          authorization,
          ports.tableAreas,
          rest,
          stop,
          track,
          tableControls(ports, panels, payload, stop),
          ports.enabledGames,
        )
      : undefined;
  const invites = invitationCleanup(ports, rest, stop, track);
  const teams = teamPanels(ports, rest, stop, payload, track);
  if (ports.openWeb && track) track(ports.openWeb(rest, invites.publish, offers.update, stop));
  async function bound(message: unknown, actor: string, channel: string, privateOnly = false) {
    if (
      !record(message) ||
      !isId(message.id) ||
      !record(message.author) ||
      message.author.id !== app ||
      message.channel_id !== channel ||
      (message.flags !== undefined && typeof message.flags !== "number")
    )
      return false;
    if (message.flags && message.flags & 64) {
      const meta = message.interaction_metadata ?? message.interaction;
      return record(meta) && record(meta.user) && meta.user.id === actor;
    }
    return !privateOnly && message.id === (await panels.read(channel));
  }

  const route = async (event: unknown) => {
    if (
      stop.aborted ||
      !record(event) ||
      event.application_id !== app ||
      ports.allowsGuild(guild) !== true ||
      !record(event.data)
    )
      return;
    const direct =
      event.guild_id === undefined && ports.cards
        ? directInvite(event, app, ports.enabledGames)
        : undefined;
    if (!direct && event.guild_id !== guild) return;
    const { id, token, data } = event;
    const channel = direct?.channelId ?? event.channel_id;
    const member = record(event.member) ? event.member : undefined;
    const actor =
      direct?.actorId ??
      (member && record(member.user) && !member.user.bot ? member.user.id : undefined);
    if (
      !isId(id) ||
      !isId(channel) ||
      !isId(actor) ||
      typeof token !== "string" ||
      !/^[A-Za-z0-9._-]{1,512}$/.test(token) ||
      token === "." ||
      token === ".."
    )
      return;
    if (
      event.type === 2 &&
      data.name === "全服游戏管理" &&
      data.guild_id === guild &&
      !commandIds.has(data.name)
    ) {
      commandIds = await ensureManagementId(rest, app, guild, commandIds, data);
    }
    // 其他指令（包括公告）不截取、不应答。禁止全局同名指令和私信冒充服内入口。
    if (
      !direct &&
      member &&
      mini &&
      ((event.type === 2 &&
        typeof data.name === "string" &&
        parseMystery(data) &&
        data.guild_id === guild &&
        isId(data.id) &&
        commandIds.get(data.name) === data.id) ||
        ((event.type === 3 || event.type === 5) &&
          typeof data.custom_id === "string" &&
          /^(ms|mr|mn|ma):/.test(data.custom_id)))
    ) {
      await mini({ id, token, actor, channel, member, event, data });
      return;
    }
    // 旧管理指令及旧目录控件不再具有写入路径。常驻玩家面板继续使用原绑定。
    if (
      (event.type === 2 &&
        (data.name === "游戏管理" || data.name === "全服游戏管理" || data.name === "游戏设置")) ||
      (event.type === 3 &&
        typeof data.custom_id === "string" &&
        data.custom_id.startsWith("og:area:") &&
        data.custom_id !== "og:area:2:overview")
    ) {
      if (
        event.type === 2 &&
        (data.guild_id !== guild || !isId(data.id) || commandIds.get(String(data.name)) !== data.id)
      )
        return;
      await rest("POST", "/interactions/" + id + "/" + token + "/callback", {
        type: 4,
        data: {
          flags: 64,
          content:
            data.name === "游戏管理"
              ? "请填写有效的区域 ID，重新使用 /游戏管理。"
              : "此入口已更新，请重新打开管理指令。",
        },
      });
      return;
    }
    let intent: Intent | undefined;
    let post: ReturnType<typeof postCommand>;
    let change: ReturnType<typeof areaAction>;
    let card: ReturnType<typeof cardAction>;
    let editingTeam = false;
    let publicOffer = false;
    if (direct) {
      card = direct.card;
      intent = direct.intent ?? { op: "join" };
    } else if (event.type === 2) {
      if (
        data.guild_id !== guild ||
        typeof data.name !== "string" ||
        !ids.has(data.name) ||
        ids.get(data.name) !== data.id
      )
        return;
      post = postCommand(data, ids);
      intent = slash(data, ids);
    } else if (event.type === 3 && record(event.message)) {
      const input = component(data, event.message, actor);
      if (input) {
        card = cardAction(input, event.message, app, channel, actor);
        change = areaAction(input);
        if (input.component_type === 2 && input.custom_id === postButton(channel)) {
          if (await bound(event.message, actor, channel, true)) post = "open";
        } else if (card !== undefined) {
          if (ports.cards && card) intent = { op: card.op === "sendInvite" ? "invite" : "join" };
        } else if (change) {
          if (await bound(event.message, actor, channel, true)) intent = { op: "admin" };
          else change = undefined;
        } else {
          if (input.custom_id.startsWith("og:r:")) {
            intent = await offers.decode(input, event.message, channel);
            publicOffer = !!intent;
          } else if (input.custom_id.startsWith("og:p:")) {
            intent = decodeLobby(input, ports.enabledGames);
            const personal = await bound(event.message, actor, channel, true);
            if (!personal && intent?.op !== "browse" && intent?.op !== "quick") intent = undefined;
            editingTeam = personal && !!intent;
          } else {
            const decoded = ports.decode(input);
            if (!decoded) return;
            intent = cleanIntent(decoded, input);
            if (intent?.teamId) {
              if (!(await bound(event.message, actor, channel, true))) intent = undefined;
              else editingTeam = teamControls.has(intent.op);
            } else if (
              intent &&
              Array.isArray(event.message.components) &&
              event.message.components.some(
                (row: unknown) =>
                  record(row) &&
                  Array.isArray(row.components) &&
                  row.components.some(
                    (item: unknown) =>
                      record(item) &&
                      typeof item.custom_id === "string" &&
                      item.custom_id.startsWith("og:p:"),
                  ),
              )
            ) {
              // 取消选人、返回列表和保留原席都覆盖操作者的旧选择，避免留下仍能点击的确认按钮。
              editingTeam = await bound(event.message, actor, channel, true);
            }
          }
        }
      }
    } else return;

    const now = performance.now();
    const status = guard.accept(id, now);
    const watching = intent?.op === "watchList" || intent?.op === "watch";
    const clickKey = [
      actor,
      channel,
      // 进入与返回同一页是两次不同的导航。签发观战入口仍按原房和玩法防连点。
      intent?.op === "watchList" ? data.custom_id : intent?.op,
      intent?.teamId,
      intent?.game,
      intent?.page,
      intent?.view,
      intent?.memberId,
      intent?.inviteId,
      intent?.recruitVersion,
      intent?.switchFrom,
      intent?.targetId,
      intent?.targetIds?.join(","),
    ].join(":");
    if (status === "duplicate" || status === "ignore") return;
    const callback = `/interactions/${id}/${token}/callback`;
    // 原位操作连点只私密提醒，避免把仍可用的队伍控件替换成冷却提示。
    const editingDirect = !!direct?.intent;
    if (status === "limited" || ((editingTeam || editingDirect) && !guard.click(clickKey, now)))
      return void (await rest("POST", callback, {
        type: 4,
        data: {
          flags: 64,
          allowed_mentions: { parse: [] },
          ...notice("busy", "操作太快了，请稍后再试。"),
        },
      }));
    // 回执失败或结果未知不调用业务，后续仅修改最初的私密回复。
    // 只原位编辑本人私密管理或组队面板，绝不把私人结果写回公开消息。
    const editing = !!change || editingTeam || editingDirect;
    await rest("POST", callback, editing ? { type: 6 } : deferPrivate());
    if (stop.aborted) return;
    const signal = AbortSignal.any([stop, AbortSignal.timeout(10000)]);
    // 只在交付入口、邀请或提及时复核维护状态和个人链接有效期。
    const revision = ports.entryRevision?.();
    const snapshot = revision === undefined ? {} : { revision };
    const stale = (expiresAt?: number) =>
      revision === null ||
      revision !== ports.entryRevision?.() ||
      (expiresAt !== undefined && !(Date.now() < expiresAt * 1000));
    const expiredNotice = () => notice("expired", "入口或邀请已失效，请返回游戏面板查看开放状态。");
    const path = `/webhooks/${app}/${token}/messages/@original`;
    let bindTeam: (() => void) | undefined;
    let pending: { expiresAt?: number } | undefined;
    function handoff(result: Result) {
      pending =
        record(result) && typeof result.expiresAt === "number"
          ? { expiresAt: result.expiresAt }
          : {};
    }
    const handle = async (): Promise<Message> => {
      if (post) {
        const roles = member?.roles;
        if (
          !ports.postArea ||
          !Array.isArray(roles) ||
          !roles.every(isId) ||
          member?.pending ||
          !guard.click(`${actor}:${channel}:post:${post}`, performance.now())
        )
          return notice("denied", "请确认本服资格，稍后重试。");
        const area = await interactionArea(
          rest,
          guild,
          channel,
          actor,
          event.channel,
          member?.permissions,
        );
        if (!area || signal.aborted) return notice("denied", denied);
        const response = await ports.postArea(
          {
            ...area.entry,
            channelType: area.channelType,
            proof: area.proof,
            roleIds: roles,
            op: "panel",
          },
          post,
          signal,
          rest,
        );
        return payload(response ?? notice("denied", denied), ports.origin);
      }
      if (!intent || (intent.game !== undefined && !ports.enabledGames.includes(intent.game)))
        return notice("expired", expired);
      if (
        event.type === 3 &&
        !change &&
        !card &&
        !intent.teamId &&
        !publicOffer &&
        !(await bound(event.message, actor, channel))
      )
        return notice("expired", expired);
      const { op } = intent;
      const origin = direct ? await directArea(rest, guild, channel, actor, signal) : undefined;
      const roles = direct ? origin?.roles : member?.roles;
      if (!Array.isArray(roles) || !roles.every(isId)) return notice("denied", denied);
      const area = direct
        ? origin
        : await interactionArea(
            rest,
            guild,
            channel,
            actor,
            event.channel,
            member?.permissions,
            op === "admin",
          );
      if (!area || signal.aborted || (area.channelType === 15 && op !== "admin"))
        return notice("denied", denied);
      const { entry, channelType, proof } = area;
      // 仅接受原招募版本、受邀回执或本人的既有组队操作。房间服务再次核实绑定。
      const existingRecruitment =
        (op === "publicJoin" && !!intent.teamId && !!intent.recruitVersion) ||
        op === "join" ||
        ["mine", "team", "teamDisband", "teamLeave", "enter", "withdraw"].includes(op);
      // 观战沿用已有玩家资格。开关另由房间服务核实房主、原房与开局状态。
      const auth: Authorization = {
        ...entry,
        ...(existingRecruitment ? { existingRecruitment: true } : {}),
        channelType,
        proof,
        op: watching ? "spectate" : watchSetting(op) ? "team" : op,
        roleIds: roles,
      };
      if ((await ports.authorize(auth)) !== true) {
        if (
          !ports.postArea ||
          (channelType !== 11 && channelType !== 12) ||
          op === "admin" ||
          member?.pending
        )
          return notice("denied", denied);
        const info = await ports.postArea(auth, "denied", signal, rest);
        if (info)
          return direct || op === "publish"
            ? notice("denied", denied)
            : payload(info, ports.origin);
        if ((await ports.authorize(auth)) !== true) return notice("denied", denied);
      }
      if (signal.aborted || ports.allowsGuild(guild) !== true) return notice("denied", denied);
      const subject = direct?.card.inviteRef ?? card?.selected ?? intent.targetId;
      if (
        !editingTeam &&
        !editingDirect &&
        !guard.click(
          `${actor}:${channel}:${op}:${card?.op ?? intent.teamId ?? intent.game ?? intent.preview ?? ""}:${subject ?? ""}`,
          performance.now(),
        )
      )
        return notice("busy", "刚刚已受理，请查看上一次回复。");
      if (
        (intent.targetId && (op === "invite" || op === "transfer")) ||
        card?.op === "sendInvite"
      ) {
        const targetId = intent.targetId ?? card?.selected;
        if (!targetId) return notice("denied", denied);
        const verified = await targetProof(rest, entry, channelType, targetId, signal);
        if (!verified) return notice("denied", denied);
        // 转让只允许选中该桌队员，另核对接任者当前的区域和玩家组资格。移出不需目标仍在线。
        const members = record(data.resolved) && data.resolved.members;
        const selected = record(members) && members[targetId];
        const roles =
          card?.op === "sendInvite" || op === "transfer"
            ? await currentRoles(rest, verified)
            : record(selected) && selected.roles;
        if (!Array.isArray(roles) || !roles.every(isId) || signal.aborted)
          return notice("denied", denied);
        if (
          (await ports.authorize({
            ...entry,
            channelType,
            op: "join",
            actorId: targetId,
            roleIds: roles,
            proof: verified,
          })) !== true
        )
          return notice("denied", denied);
        if (signal.aborted || ports.allowsGuild(guild) !== true) return notice("denied", denied);
      }
      // 旧私密卡可能留在客户端。写入前从同一房间服务核对双规格，绝不向 Discord 复查普通操作。
      const checkPair =
        isFenghuo(intent.game) && !["game", "rules", "browse", "watchList", "friends"].includes(op);
      const checkDm = op === "inviteMany" && intent.delivery === "dm";
      // 关闭后新面板可能没有原游戏。仅此时由房间服务按原招募核实游戏与双规格。
      const closed =
        existingRecruitment &&
        ports.recruitAllowed?.(channel, auth.parentId, intent.game) === false;
      if (!direct && ((checkPair && !closed) || checkDm)) {
        const panel = await ports.game.request(
          { ...entry, ...snapshot, op: "panel", interactionId: id },
          signal,
        );
        if (
          !record(panel) ||
          panel.status !== "ok" ||
          panel.siteClosed ||
          (checkPair && !hasFenghuo(panel.games)) ||
          (checkDm && (!Array.isArray(panel.features) || !panel.features.includes("dm"))) ||
          stale() ||
          signal.aborted
        )
          return expiredNotice();
      }
      if (op === "inviteMany") {
        const targets = intent.targetIds;
        if (
          !ports.cards ||
          !intent.game ||
          !invitees(targets, games[intent.game][2] - 1) ||
          targets.includes(actor)
        )
          return notice("denied", denied);
        // 初选没有副作用。确认发送前才逐人检查原位置可见性和玩家组。
        const confirmed = await Promise.all(
          targets.map(async (targetId) => {
            const verified = await targetProof(rest, entry, channelType, targetId, signal);
            if (!verified || signal.aborted) return false;
            const roles = await currentRoles(rest, verified);
            return (
              Array.isArray(roles) &&
              roles.every(isId) &&
              !signal.aborted &&
              (await ports.authorize({
                ...entry,
                channelType,
                op: "join",
                actorId: targetId,
                roleIds: roles,
                proof: verified,
              })) === true
            );
          }),
        );
        if (
          confirmed.some((allowed) => !allowed) ||
          signal.aborted ||
          !ports.allowsGuild(guild) ||
          !(await ports.authorize(auth))
        )
          return notice("denied", "部分好友无法使用当前区域。请检查身份组与频道权限后重新选择。");
      }
      if (op === "admin") {
        if (!ports.manageArea) return notice("failed", "区域管理暂不可用，请稍后再试。");
        const result = await ports.manageArea(
          { ...auth, op, query: change ?? { view: "overview" }, interactionId: id },
          signal,
          rest,
        );
        signal.throwIfAborted();
        return payload(result, ports.origin);
      }
      const refreshOffer = (teamId: string) => {
        invites.notify(teamId);
        const pending = offers.update(teamId, entry);
        track?.(pending);
      };
      const observe = (result: Result) => {
        if (!record(result)) return;
        if (op === "invite" && result.status === "invited" && isTeamId(result.teamId)) {
          teams.notify(result.teamId, auth, "pending");
          refreshOffer(result.teamId);
          return;
        }
        if (result.status !== "ok") return;
        if ((op === "teamLeave" || op === "teamDisband") && isTeamId(intent?.teamId)) {
          teams.forget(actor, intent.teamId);
          teams.notify(intent.teamId, auth, "members");
          refreshOffer(intent.teamId);
          return;
        }
        const { team } = result;
        if (
          returnsTeam.has(op) &&
          validTeam(team, actor, result.members, result.capacity, result.game) &&
          (!intent?.teamId || intent.teamId === team.id)
        ) {
          if (!intent?.view && !direct)
            bindTeam = () => teams.bind(entry, channelType, id, team, path);
          if (changesTeam.has(op)) {
            teams.notify(team.id, auth, "members");
            if (op !== "recruit" && !watchSetting(op)) refreshOffer(team.id);
          }
          if (isTeamId(intent?.switchFrom) && intent.switchFrom !== team.id) {
            teams.notify(intent.switchFrom, auth, "members");
            refreshOffer(intent.switchFrom);
          }
        }
      };
      if (card) {
        if (!ports.cards) return notice("expired", expired);
        if (direct) {
          if (direct.keep) return notice("done", "已取消换桌，原席不变。");
          const panel = await ports.game.request(
            {
              ...entry,
              ...snapshot,
              ...(closed
                ? { op: "inviteState" as const, inviteId: card.inviteRef }
                : { op: "panel" as const }),
              interactionId: id,
            },
            signal,
          );
          if (
            !record(panel) ||
            panel.status !== "ok" ||
            panel.siteClosed ||
            !Array.isArray(panel.features) ||
            !panel.features.includes("dm") ||
            (checkPair && (!hasFenghuo(panel.games) || (closed && panel.game !== intent.game))) ||
            (editingDirect && !panel.features.includes("switch")) ||
            stale() ||
            signal.aborted
          )
            return expiredNotice();
        }
        const { op: action, inviteRef, messageId } = card;
        const decision = direct?.intent
          ? {
              kind: "join" as const,
              result: await ports.game.request(
                { ...direct.intent, ...entry, ...snapshot, interactionId: id },
                signal,
              ),
            }
          : await ports.cards.request(
              { ...entry, ...snapshot, op: action, inviteRef, messageId, interactionId: id },
              signal,
            );
        signal.throwIfAborted();
        if (
          card.op === "sendInvite" &&
          decision.kind === "send" &&
          decision.targetId === card.selected
        ) {
          if ((await ports.authorize(auth)) !== true || ports.allowsGuild(guild) !== true)
            return notice("denied", denied);
          signal.throwIfAborted();
          if (stale(decision.expiresAt)) return expiredNotice();
          const body = targeted(
            decision.targetId,
            card.inviteRef,
            decision.summary,
            id,
            decision.expiresAt,
            actor,
          );
          await invites.publish(entry, channel, decision.teamId, body);
          return notice("invite", "已在当前区域发送定向邀请。只有受邀的好友可以加入组队。");
        }
        if (card.op === "decline" && decision.kind === "declined") {
          if (isTeamId(decision.teamId)) {
            teams.notify(decision.teamId, auth, "pending");
            refreshOffer(decision.teamId);
          }
          return notice("declined", "已拒绝本次邀请。");
        }
        if (card.op === "join" && decision.kind === "join") {
          if (record(decision.result) && !matchesGame(decision.result, intent.game))
            return expiredNotice();
          observe(decision.result);
          const link = ports.privateLink(decision.result);
          if (link) handoff(decision.result);
          const personal = ports.render(intent, decision.result, actor);
          if (direct) {
            if (record(decision.result) && decision.result.status === "confirm_switch") {
              if (editingDirect || decision.result.inviteId !== inviteRef) return expiredNotice();
              const confirm = directSwitch(personal, channel, actor, inviteRef, direct.sender);
              if (!confirm) return expiredNotice();
              handoff(decision.result);
              return payload(confirm, ports.origin);
            }
            const entryRows =
              personal.components?.flatMap((row) =>
                record(row) && row.type === 1 && Array.isArray(row.components)
                  ? row.components.filter(
                      (item: unknown) =>
                        record(item) && item.type === 2 && item.style === 5 && item.url === link,
                    )
                  : [],
              ) ?? [];
            return payload(
              {
                ...personal,
                content: `如需查看当前房间，请回到 <#${channel}> 点「我的房间」。`,
                components:
                  link && entryRows.length === 1 ? [{ type: 1, components: entryRows }] : [],
              },
              ports.origin,
              link,
            );
          }
          return payload(personal, ports.origin, link);
        }
        return notice("expired", "邀请已失效或当前不可用。请联系房主重新邀请。");
      }
      const request: Intent = {
        op,
        ...(intent.game ? { game: intent.game } : {}),
        ...(op === "publicJoin" && intent.recruitVersion
          ? { recruitVersion: intent.recruitVersion }
          : {}),
        ...((op === "browse" || op === "watchList") && intent.page ? { page: intent.page } : {}),
        ...(op === "watch" && intent.watchRef ? { watchRef: intent.watchRef } : {}),
        ...(intent.targetId ? { targetId: intent.targetId } : {}),
        ...(op === "inviteMany" && intent.targetIds ? { targetIds: intent.targetIds } : {}),
        ...(intent.teamId ? { teamId: intent.teamId } : {}),
        ...(intent.switchFrom ? { switchFrom: intent.switchFrom } : {}),
        ...(intent.inviteId ? { inviteId: intent.inviteId } : {}),
        ...(intent.recruit ? { recruit: true } : {}),
      };
      const result = await ports.game.request(
        { ...request, ...entry, ...snapshot, interactionId: id },
        signal,
      );
      signal.throwIfAborted();
      if (record(result) && !matchesGame(result, intent.game)) return expiredNotice();
      if (watching || watchSetting(op)) {
        if ((await ports.authorize(auth)) !== true || !ports.allowsGuild(guild))
          return notice("denied", denied);
        signal.throwIfAborted();
        if (stale()) return expiredNotice();
        if (
          watchSetting(op) &&
          record(result) &&
          result.status === "ok" &&
          !changedWatch(intent, result, actor, ports.enabledGames)
        )
          return notice("expired", "房间已变化，请从「我的房间」重新查看观战设置。");
      }
      const link =
        op === "watch"
          ? watchEntry(intent, result, ports.enabledGames, ports.origin)?.link
          : ports.privateLink(result);
      // 只允许经核实的观战回执或本人的组队入口。邀请回执不包含受邀者的链接。
      if (
        link !== undefined &&
        (op === "watch" ? link !== ports.privateLink(result) : !returnsTeam.has(op))
      )
        throw Error();
      observe(result);
      let body = ports.render(intent, result, actor);
      if (
        (op === "recruit" || intent.recruit) &&
        record(result) &&
        result.status === "ok" &&
        validTeam(result.team, actor, result.members, result.capacity, result.game) &&
        result.team.hostId === actor &&
        (!intent.teamId || intent.teamId === result.team.id) &&
        Array.isArray(result.features) &&
        result.features.includes("recruit") &&
        result.team.recruiting === true &&
        !stale() &&
        (await ports.authorize(auth)) === true &&
        !signal.aborted
      ) {
        const visible = await offers.update(result.team.id, entry, id);
        body = {
          ...body,
          content: visible
            ? "📣 招募卡已发布到当前区域。"
            : "⚠️ 无法确认招募卡状态。请核对本区域，并从「更多」调整公开设置。",
        };
      }
      if (
        op === "inviteMany" &&
        record(result) &&
        result.status === "ok" &&
        validTeam(result.team, actor, result.members, result.capacity, result.game) &&
        result.team.hostId === actor &&
        (!intent.teamId || intent.teamId === result.team.id)
      ) {
        const content = await deliverBatch(
          ports,
          rest,
          entry,
          intent,
          result,
          id,
          signal,
          revision,
          async () => (await ports.authorize(auth)) === true,
          invites.publish,
        ).catch(() =>
          intent?.delivery === "dm"
            ? "✉️ 无法确认私信投递。没有公开发送。请在原区域查看待回应状态。"
            : "✉️ 无法确认送达。请查看本区域的邀请卡和待回应状态。",
        );
        body = { ...body, content };
      }
      if (op === "publish") {
        // 聚合数据请求期间区域可能被排除。发布前重新读取本机授权，不请求 Discord。
        const canPublish = async () =>
          (await ports.authorize(auth)) === true &&
          ports.allowsGuild(guild) === true &&
          !signal.aborted;
        if (!(await canPublish())) return notice("denied", denied);
        return notice(
          "done",
          await panels.publish(channel, id, payload(body, ports.origin), canPublish),
        );
      }
      const ref = op === "invite" && intent.targetId ? ports.cards?.reference(result) : undefined;
      if (link || ref) handoff(result);
      return payload(
        ref && intent.targetId ? offer(body, ref, intent.targetId) : body,
        ports.origin,
        link,
      );
    };
    const deadline = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(Error()), { once: true });
      if (signal.aborted) reject(Error());
    });
    // 回复超时不等于区域写入或面板绑定已结束。停机还要等待实际操作。
    const work = handle();
    track?.(work);
    const reply = await Promise.race([work, deadline]).catch(() =>
      notice(
        "failed",
        post
          ? "暂时无法核对本帖设置，请稍后使用 /游戏设置 查询。"
          : card?.op === "sendInvite"
            ? "无法确认发送结果，请先核对当前位置。不会自动重发或改用私信。"
            : intent?.op === "admin"
              ? "暂时无法确认区域设置，请重新打开管理面板核对。"
              : unavailable,
      ),
    );
    if (stop.aborted) return;
    const expiredEntry = !!pending && stale(pending.expiresAt);
    // 观战原位编辑的是独立的浏览卡，不替换本人的组队卡及其待回应提醒。
    if (editingTeam && !watching) teams.forget(actor, intent?.teamId);
    await rest("PATCH", path, {
      ...(editing ? { content: "", embeds: [], components: [] } : {}),
      ...(expiredEntry ? expiredNotice() : reply),
      allowed_mentions: { parse: [] },
    });
    if (!expiredEntry && !signal.aborted) bindTeam?.();
  };
  return Object.assign(route, { ownsDirect: invites.ownsDirect });
}
