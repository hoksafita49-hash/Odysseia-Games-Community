// 全流程只使用本次装配的合成成员。所有入口来自实际交互回执，不拼装席号或入口。
import { need } from "../tests/free-v2-01/fixture-four.mjs";
import { actions, has, identities, links, locatorOf, otherChannel } from "./friend-team.mjs";

const sameIds = (left, right) =>
  left?.length === right.length && right.every((id, i) => left[i] === id);
const publicCard = (bot, label, previous) => {
  const matches = [...bot.messages.values()].filter(
    (message) => !previous?.has(message.id) && has(message, label),
  );
  need(matches.length === 1 && !links(matches[0]).length, `应只有一张不含入口的公开卡 · ${label}`);
  return matches[0];
};
const currentTeam = (bot, actor) => bot.dispatch(actor, "mine");
function outstanding(bot, offer, pending) {
  if (!pending.length) {
    need(!bot.messages.has(offer.id), "全部回应后仍有频道邀请消息");
    return;
  }
  need(
    bot.messages.get(offer.id) === offer &&
      offer.content === pending.map((id) => `<@${id}>`).join(" ") &&
      !offer.allowed_mentions.parse.length &&
      !offer.allowed_mentions.users?.length &&
      has(offer, "接受邀请") &&
      has(offer, "拒绝邀请"),
    "多人邀请须原位移除已回应者，不能重新提及其他人",
  );
}
function roster(result, game, ids, pending, slots) {
  const { team } = result;
  need(
    result.status === "ok" &&
      result.game === game &&
      result.members === ids.length &&
      result.teamId === team?.id &&
      team.hostId === ids[0] &&
      sameIds(team.memberIds, ids) &&
      !team.playing &&
      team.seats.every((s, i) => s.id === ids[i] && s.status === "reserved") &&
      team.seats.length === ids.length &&
      sameIds(
        team.pending.map((o) => o.id),
        pending,
      ) &&
      result.remaining === result.capacity - ids.length - pending.length &&
      team.publicSlots === slots &&
      result.publicSlots === slots,
    "队员、待回应、留位与可补名额不符",
  );
}
async function invite(bot, plan, targets, usePicker) {
  const capacity = plan.capacity ?? plan.count;
  const [host] = identities(plan);
  const { press, panel, stats } = bot;
  const previous = new Set(bot.messages.keys());
  const before = stats.invites;
  const board = await press(host, panel, 3, [plan.game]);
  need(has(board, "和好友玩") && has(board, "创建房间") && has(board, "快速加入"), "缺少建队选项");
  const source = usePicker ? board : await press(host, board, "创建房间", undefined, true);
  if (!usePicker) {
    const created = await currentTeam(bot, host);
    roster(created, plan.game, [host], [], 0);
    need(created.mode === "friends" && locatorOf(source), "直接创建默认私人等候");
  }
  const picker = await press(host, source, usePicker ? "和好友玩" : "邀请好友");
  const menu = actions(picker).find((c) => c.type === 5);
  need(menu?.max_values === capacity - 1 && menu.min_values === 1, "选人上限应为剩余席数");
  const chosen = await press(host, picker, 5, targets);
  need(before === stats.invites && !links(chosen).length, "未确认选人时不得投递或签发入口");
  if (usePicker) need((await currentTeam(bot, host)).status === "no_room", "选人时提前建房");
  else roster(await currentTeam(bot, host), plan.game, [host], [], 0);
  const owner = await press(host, chosen, "确认并在此提及", undefined, true);
  const offer = publicCard(bot, "接受邀请", previous);
  need(
    stats.invites === before + 1 &&
      has(offer, "拒绝邀请") &&
      sameIds(offer.allowed_mentions.users, targets) &&
      !offer.allowed_mentions.parse.length &&
      offer.content === targets.map((id) => `<@${id}>`).join(" ") &&
      targets.every((id) => owner.embeds[0].description.includes(`<@${id}>`)) &&
      owner.embeds[0].description.includes("等待回应") &&
      locatorOf(owner),
    "多选确认只投递一次，频道邀请须逐人绑定且没有网页链接",
  );
  const pending = await currentTeam(bot, host);
  roster(pending, plan.game, [host], targets, 0);
  need(
    pending.capacity === capacity &&
      pending.mode === "friends" &&
      (await bot.dispatch(targets[0], "browse", { game: plan.game })).rooms.length === 0 &&
      (await bot.dispatch(targets[0], "quick", { game: plan.game })).status === "no_room",
    "私人队伍不能经公开入口加入",
  );
  return { owner, offer, roomId: pending.teamId };
}

export async function prepareTeam(lab, bot, plan, mixed = false) {
  const { count, game, capacity = count } = plan;
  const partial = count < capacity;
  need(
    !partial || (game === "fuse" && count >= 2 && capacity === 5 && !mixed),
    "只有炸弹猫可少于五席组队",
  );
  const ids = identities(plan);
  const [host, invited] = ids;
  const outsider = lab.plans.find((p) => p.game !== game).identities[0].id;
  const targets = mixed ? [invited, outsider] : ids.slice(1);
  const logins = () => lab.queries?.().login ?? lab.requests();
  const before = logins();
  const { owner, offer, roomId } = await invite(bot, plan, targets, mixed);
  const original = structuredClone(offer);
  const rows = lab.logs.get(roomId);
  const cards = [owner];
  const { dispatch, press } = bot;
  const previous = rows.length;
  const refused = await press(host, offer, "接受邀请");
  need(!links(refused).length && rows.length === previous, "未被邀请者不得代为接受");
  if (mixed && count === 4) {
    await press(host, owner, "公开招人");
    const mixedRoom = await currentTeam(bot, host);
    roster(mixedRoom, game, [host], targets, 1);
    need(mixedRoom.mode === "mixed" && mixedRoom.team.recruiting, "定向留位只允许补剩余一人");
  }
  cards.push(await press(invited, offer, "接受邀请", undefined, true));
  outstanding(bot, offer, targets.slice(1));
  if (mixed) {
    const declined = await press(outsider, offer, "拒绝邀请", undefined, true);
    outstanding(bot, offer, []);
    need(
      !links(declined).length && (await currentTeam(bot, outsider)).status === "no_room",
      "拒绝不入队",
    );
    roster(await currentTeam(bot, host), game, ids.slice(0, 2), [], count === 4 ? 2 : 0);
    if (count === 3) await press(host, owner, "公开招人");
    const recruit = publicCard(bot, "加入游戏");
    need(
      bot.stats.recruits === 1 &&
        recruit.embeds[0].description.includes(`<@${host}>`) &&
        !JSON.stringify(recruit).includes(invited) &&
        !recruit.embeds[0].image &&
        has(recruit, "游戏规则"),
      "公开招募只展示必要摘要、加入和规则",
    );
    cards.push(await press(ids[2], recruit, "加入游戏"));
    if (count === 4) cards.push(await press(ids[3], bot.panel, "快速加入"));
    need(!has(recruit, "加入游戏") && bot.stats.recruits === 1, "满员后原招募卡停止加入");
  } else {
    for (let i = 2; i < ids.length; i++) {
      cards.push(await press(ids[i], offer, "接受邀请"));
      outstanding(bot, offer, ids.slice(i + 1));
    }
  }
  const result = await currentTeam(bot, host);
  roster(result, game, ids, [], 0);
  const full = await dispatch(host, "invite");
  need(
    full.status === (partial ? "ok" : "full") &&
      full.members === count &&
      full.capacity === capacity &&
      full.remaining === capacity - count,
    "满席停止邀请，未满只邀请剩余席数",
  );
  const locators = cards.map((card, i) => {
    const canInvite = partial && i === 0;
    need(
      card.embeds[0].title.includes(partial ? "可以开始" : "人员已齐") &&
        card.embeds[0].description.includes("准备") &&
        ids.every((id) => card.embeds[0].description.includes(`<@${id}>`)) &&
        has(card, "邀请好友") === canInvite &&
        has(card, "公开招人") === canInvite,
      "全员收到各自更新后的私人卡，只有未满席房主可补邀",
    );
    return locatorOf(card);
  });
  need(
    result.teamId === roomId &&
      new Set(locators).size === count &&
      logins() === before &&
      rows.filter((r) => r.event.kind === "create").length === 1 &&
      rows.filter((r) => r.event.kind === "join").length === count - 1 &&
      rows.every(
        (r) =>
          ["create", "team", "join"].includes(r.event.kind) &&
          !r.event.gameId &&
          r.event.seq === null &&
          r.record.snapshot.snapshot === null &&
          r.record.snapshot.members.every((m) => m.reservation && !m.ready),
      ),
    "建队、邀请与全员接受须先于首次网页登录，不能发牌、开钟或替人准备",
  );
  return { roomId, rows, locators, offer: original };
}

// 检查首次邀请留下的旧消息。受邀人再次点击，不得取得新入口、重建房间或恢复旧席。
export async function checkRetired(bot, plan, offer, rows) {
  const prior = rows.length;
  const accepts = (m) => actions(m).some((a) => a.label === "接受邀请" && !a.disabled);
  const reply = await bot.press(plan.identities[1].id, offer, "接受邀请");
  need(!links(reply).length && prior === rows.length, "已清空房间的旧邀请仍能使用");
  await checkEmpty(bot, plan, rows);
  const visible = [...bot.messages.values()].filter(accepts).length;
  console.log("频道中仍显示可点击接受按钮的历史邀请卡", visible);
  return visible;
}

// 网页离席前监控实际首发路径。每人只登录一次，普通操作和后台资格读取独立计数。
export function checkQueries(lab, logins, label) {
  const { login, refresh, ordinary } = lab.queries();
  need(login === 3 * logins && ordinary === 0, `${label} · 登录交换、身份或身份组查询次数异常`);
  return { login, refresh, ordinary };
}

export function checkArrival(lab, plan, rows, online) {
  const latest = rows.at(-1).record.snapshot;
  need(
    rows.filter((r) => r.event.kind === "claim").length === online &&
      latest.members.length === plan.count &&
      latest.host === 0 &&
      !latest.gameId &&
      latest.snapshot === null &&
      !latest.held.length &&
      latest.members.every(
        (m, i) =>
          m.seat === i &&
          !m.ready &&
          !m.offline &&
          m.until === null &&
          m.id === lab.accounts.get(plan.identities[i].id)?.accountId &&
          (i < online
            ? !m.reservation && m.displayName === plan.identities[i].username
            : !!m.reservation),
      ),
    "本人入口自动落原席，到齐前也不能预先准备或开局",
  );
}

export async function checkEmpty(bot, plan, rows) {
  const latest = rows.at(-1);
  need(
    !latest.members.length &&
      !latest.record.snapshot.members.length &&
      !latest.record.snapshot.held.length,
    "离席后仍占用房间",
  );
  for (const actor of identities(plan))
    need((await currentTeam(bot, actor)).status === "no_room", "离席后不能找到旧席");
  const summary = await bot.dispatch(plan.identities[0].id, "panel");
  need(!summary.waiting && !summary.playing, "原桌仍在目录中");
}

async function closeTeam(bot, actor, owner, roomId) {
  const more = await bot.press(actor, owner, "更多");
  const prompt = await bot.press(actor, more, "解散房间");
  need(
    has(prompt, "确认解散") && (await currentTeam(bot, actor)).teamId === roomId,
    "未确认解散时仍在原队",
  );
  await bot.press(actor, prompt, "确认解散", undefined, true);
  need((await currentTeam(bot, actor)).status === "no_room", "确认后仍有原队");
}

export async function mixedRace(lab, bot) {
  const plan = lab.plans.find((p) => p.game === "m1");
  const [host, yes, no, third] = identities(plan);
  const [a, b, held] = identities(lab.plans.find((p) => p.game === "m2"));
  const { dispatch, press } = bot;
  const { owner, offer, roomId } = await invite(bot, plan, [yes, no], true);
  const rows = lab.logs.get(roomId);
  const game = plan.game;
  const key = { teamId: roomId };
  await press(host, owner, "公开招人");
  roster(await currentTeam(bot, host), game, [host], [yes, no], 1);
  const recruit = publicCard(bot, "加入游戏");
  const { recruitVersion } = await dispatch(host, "recruitState", key);
  need(Number.isSafeInteger(recruitVersion) && recruitVersion > 0, "招募卡缺少有效代次");
  const oldRecruit = structuredClone(recruit);
  await press(yes, offer, "接受邀请");
  outstanding(bot, offer, [no]);
  await press(third, recruit, "加入游戏");
  need(bot.stats.recruitClicks === 1, "通过招募卡加入须校验原代次");
  roster(await currentTeam(bot, host), game, [host, yes, third], [no], 0);
  need((await dispatch(a, "quick", { game })).status === "no_room", "不能挤占定向预留");
  await press(no, offer, "拒绝邀请");
  outstanding(bot, offer, []);
  roster(await currentTeam(bot, host), game, [host, yes, third], [], 1);
  need(
    publicCard(bot, "加入游戏") === recruit &&
      bot.stats.recruits === 1 &&
      (await dispatch(host, "inviteMany", { game, ...key, targetIds: [no] })).status === "cooldown",
    "拒绝只恢复原招募空位，不重发邀请或重建卡片",
  );
  const at = rows.length;
  const wins = await Promise.all(
    [a, b].map((actor) => dispatch(actor, "publicJoin", { game, ...key })),
  );
  const successful = wins.findIndex((entry) => entry.status === "ok");
  need(
    successful >= 0 &&
      wins[1 - successful].status === "full" &&
      !wins[1 - successful].link &&
      rows.length === at + 1 &&
      rows[at].event.kind === "join",
    "争最后一席只能有一笔成功",
  );
  const winner = [a, b][successful];
  roster(await currentTeam(bot, host), game, [host, yes, third, winner], [], 0);
  need(
    (await currentTeam(bot, [a, b][1 - successful])).status === "no_room" &&
      (await dispatch(winner, "teamLeave", key)).status === "ok" &&
      (await dispatch(host, "inviteMany", { game, ...key, targetIds: [held] })).status === "ok",
    "争席失败者无占位，胜者主动退队后可再定向留位",
  );
  const more = await press(host, owner, "更多");
  const stopped = await press(host, more, "停止公开");
  need(
    !bot.messages.has(recruit.id) &&
      (await dispatch(host, "recruitState", key)).status === "no_room",
    "停止公开须撤回原招募卡",
  );
  const after = await currentTeam(bot, host);
  roster(after, game, [host, yes, third], [held], 0);
  need(
    after.mode === "friends" &&
      has(stopped, "进入游戏") &&
      (await dispatch(held, "join")).status === "ok" &&
      (await dispatch(held, "teamLeave", key)).status === "ok",
    "停止公开不影响已有定向邀请",
  );
  roster(await currentTeam(bot, host), game, [host, yes, third], [], 0);
  const stale = await press(a, oldRecruit, "加入游戏");
  need(
    (await dispatch(a, "browse", { game })).rooms.length === 0 &&
      (await dispatch(a, "quick", { game })).status === "no_room" &&
      (await dispatch(a, "publicJoin", { game, ...key })).status === "no_room" &&
      !links(stale).length &&
      (await dispatch(a, "publicJoin", { game, ...key, recruitVersion })).status === "expired" &&
      bot.stats.recruitClicks === 1 &&
      bot.stats.recruits === 1 &&
      !bot.messages.has(recruit.id),
    "退队后公开入口不能自动恢复",
  );
  const second = await dispatch(host, "recruit", key);
  const reopened = await dispatch(host, "recruitState", key);
  need(
    second.status === "ok" &&
      reopened.status === "ok" &&
      reopened.publicSlots === 1 &&
      Number.isSafeInteger(reopened.recruitVersion) &&
      reopened.recruitVersion !== recruitVersion &&
      (await dispatch(a, "publicJoin", { game, ...key, recruitVersion })).status === "expired" &&
      (await currentTeam(bot, a)).status === "no_room" &&
      (await dispatch(host, "stopPublic", key)).status === "ok",
    "房主重新开启招募时，上一轮的旧卡不得重新生效",
  );
  need((await dispatch(host, "teamDisband", key)).status === "ok", "清理混合桌");
  await checkEmpty(bot, plan, rows);
  checkQueries(lab, 0, "混合桌补位");
  console.log("C · 邀两人后公开一席，接受、拒绝、抢末席、停止公开及保留定向邀请通过");
}

export async function solo(lab, bot) {
  const [host, guest] = identities(lab.plans.find((p) => p.game === "x1"));
  const [nextHost, late] = identities(lab.plans.find((p) => p.game === "d1"));
  const { dispatch, press, panel } = bot;
  const game = "x1";
  const list = () => dispatch(late, "browse", { game });
  const initial = lab.logs.size;
  const board = await press(host, panel, 3, [game]);
  const empty = await press(host, board, "快速加入");
  need(
    has(empty, "浏览房间") &&
      has(empty, "建桌招人") &&
      has(empty, "返回") &&
      initial === lab.logs.size &&
      bot.stats.recruits === 0,
    "无房时给出选项，不自动排队、开桌或招人",
  );
  const owner = await press(host, empty, "建桌招人", undefined, true);
  const recruit = publicCard(bot, "加入游戏");
  const first = await currentTeam(bot, host);
  roster(first, game, [host], [], 1);
  need((await list()).rooms.length === 1 && lab.logs.size === initial + 1, "仅创建一张公开桌");
  const elsewhere = { game, channelId: otherChannel };
  need(
    (await dispatch(late, "browse", elsewhere)).rooms.length === 0 &&
      (await dispatch(late, "quick", elsewhere)).status === "no_room" &&
      (await dispatch(late, "publicJoin", { ...elsewhere, teamId: first.teamId })).status ===
        "no_room" &&
      (await dispatch(host, "mine", elsewhere)).status === "wrong_area",
    "两个获准区域的房源、名单和入口仍须隔离",
  );
  const catalog = await press(late, panel, "浏览房间");
  const joined = await press(guest, panel, "快速加入");
  need(locatorOf(joined) && !has(recruit, "加入游戏"), "快速加入后满员停止招募");
  roster(await currentTeam(bot, host), game, [host, guest], [], 0);
  const stale = await press(late, catalog, "加入 1");
  need(has(stale, "换一桌") && !links(stale).length, "旧列表满员后可换一桌");
  const second = await dispatch(nextHost, "create", { game });
  const key = { teamId: second.teamId };
  need(
    second.status === "ok" &&
      (await dispatch(nextHost, "publishRoom", key)).status === "ok" &&
      (await list()).rooms.length === 1 &&
      bot.stats.recruits === 1,
    "仅大厅公开不额外发布招募",
  );
  need(locatorOf(await press(late, stale, "换一桌")), "改投未取得本人入口");
  roster(await currentTeam(bot, nextHost), game, [nextHost, late], [], 0);
  await closeTeam(bot, host, owner, first.teamId);
  need(!bot.messages.has(recruit.id), "解散后招募消息已撤回");
  need((await dispatch(nextHost, "teamDisband", key)).status === "ok", "清理备选桌");
  need(
    [...lab.logs.values()].every((rows) => !rows.at(-1).members.length) &&
      (await list()).rooms.length === 0,
    "找桌专项仍有空桌占位",
  );
  checkQueries(lab, 0, "单人找桌");
  console.log("D · 无房、建桌招人、快速加入、满员改投、区域隔离与解散清理通过");
}
