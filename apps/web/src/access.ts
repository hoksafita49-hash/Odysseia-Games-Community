import { type AuthErrorCode, type UserView, version } from "@odysseia/core";
import { computed, onMounted, onUnmounted, provide, ref, shallowRef } from "vue";
import { invitationIntentKey } from "./free-room.js";
import {
  CommunityClosed,
  cleanEntry,
  type Gateway,
  retryTime,
  Unavailable,
  unavailableInvite,
} from "./gateway.js";

type Phase =
  | AuthErrorCode
  | "ROOM_UNAVAILABLE"
  | "communityClosed"
  | "checking"
  | "interrupted"
  | "leaving"
  | "signing"
  | "ready"
  | "logoutFailed";
export const words = {
  communityClosed: ["正式服暂未开放", "请留意社区的开服通知，稍后再来查看。", "检查开放状态"],
  UNAUTHORIZED: ["欢迎入席", "进入正式服前，请通过 Discord 核验社区身份组。", "使用 Discord 登录"],
  CANCELLED: ["已取消授权", "你还没有登录。准备好后，可以重新前往 Discord 授权。", "重新授权"],
  ROLE_REQUIRED: [
    "暂未获得资格",
    "请确认你已加入指定的 Discord 社区，并拥有对应身份组。",
    "重新登录",
  ],
  BANNED: ["账号已被封禁", "此账号暂时无法进入游戏。如有疑问，请联系社区管理员。", "重新核验"],
  SESSION_EXPIRED: ["登录已过期", "请重新登录，以便核验你的社区身份。", "重新登录"],
  AUTH_UNAVAILABLE: [
    "暂时无法核验",
    "请检查网络，稍后再试。若授权页面打不开，可换用外部浏览器。",
    "重试",
  ],
  RATE_LIMITED: [
    "请求过于频繁",
    "身份核验暂时受限。请等倒计时结束后再核验，无需刷新页面。",
    "重新核验",
  ],
  ROOM_UNAVAILABLE: [
    "邀请不可用或无权加入",
    "已组队可从 Discord 面板的「我的房间」进入游戏。尚未加入时，请联系房主确认邀请。",
    "返回大厅",
  ],
  checking: ["正在核验身份", "正在检查此浏览器中的登录状态。", "请稍候"],
  interrupted: ["连接暂时中断", "联网后会自动继续，也可以点「重试」。", "重试"],
  leaving: ["正在退出", "正在结束本次登录。", "请稍候"],
  logoutFailed: ["未能确认退出", "当前会话可能仍然有效，请检查网络后再次退出。", "重新退出"],
  signing: ["正在登录", "请在 Discord 完成授权，返回后将继续核验身份。", "请稍候"],
  ready: ["已登录", "社区身份已核验。", "退出登录"],
} as const satisfies Record<Phase, readonly [string, string, string]>;

// 多页共用 HttpOnly Cookie。并发轮换中旧凭据的 401 可能先于后继 Cookie 到达。
// 在同次核验的超时预算内等两次，只重读本人会话，不重放任何写操作。
function waitForRotation(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      window.clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

// 只在本标签保存限流截止时间，不跨账号推断服务端的限流范围。
const waitKey = "odysseia.web.retryAt";
function savedDeadline() {
  try {
    const raw = sessionStorage.getItem(waitKey);
    const time = Number(raw);
    if (Number.isSafeInteger(time) && time > Date.now() && time < 8.64e15) return time;
    if (raw !== null) sessionStorage.removeItem(waitKey);
  } catch {
    // 禁用存储时仍在当前文档内计时。
  }
  return 0;
}

type SeatCheck = (occupied: boolean, sync: () => void) => void;

export function useAccess(api: Gateway, checkRooms = false) {
  const { destination: target, entry: original, returned } = cleanEntry();
  const afterInvite = ref(returned);
  const destination = ref(target);
  let invitation = original;
  // 只在当前邀请的内存中固定首次查座的本人。前后台切换或限流重试不能换绑。
  let seatIntent: string | undefined;
  let fresh = !!original.locator;
  let dismissed = false;
  const phase = ref<Phase>("checking");
  const originalSeat = ref(false);
  const enterClub = ref(false);
  const checkSeat = shallowRef<SeatCheck>();
  if (checkRooms) provide(invitationIntentKey, () => (checkSeat.value ? seatIntent : undefined));
  const user = shallowRef<UserView>();
  const countdown = ref(0);
  const busy = computed(() => ["checking", "leaving", "signing"].includes(phase.value));
  const invite = computed(() => destination.value === "invite");
  // 回跳后的 401 不足以判断拒绝原因，只提示下一步。
  const retryLogin = computed(
    () =>
      phase.value === "UNAUTHORIZED" &&
      (invite.value ? checkRooms && invitation.returning : afterInvite.value),
  );
  const title = computed(() => {
    if (retryLogin.value) return "登录未完成";
    if (phase.value === "UNAUTHORIZED" && invite.value)
      return checkRooms ? "登录进入游戏" : "接受房间邀请";
    return words[phase.value][0];
  });
  const summary = computed(() => {
    if (retryLogin.value && invite.value)
      return "若授权页打不开，请换个网络后重试。也可从 Discord「我的房间」用系统浏览器打开「进入游戏」。";
    if (retryLogin.value)
      return "请核对 Discord 账号和社区身份组。已组队可从「我的房间」进入原桌。";
    if (!checkRooms && phase.value === "ROOM_UNAVAILABLE")
      return "请联系房主确认空位和加入资格，再打开有效的邀请链接。";
    if (invite.value && phase.value === "communityClosed")
      return "开服后可继续接受邀请。如果你已登录且邀请有效，继续后可能直接入席。";
    if (invite.value && phase.value === "AUTH_UNAVAILABLE")
      return "请检查网络后重试，入口有效时可直接入席。也可从 Discord 的「我的房间」进入游戏，无需重新邀请。";
    if (invite.value && phase.value === "UNAUTHORIZED")
      return checkRooms
        ? "请用打开入口时的 Discord 账号登录。通过社区身份组核验后，自动返回对应房间。"
        : "请使用拥有对应社区身份组的 Discord 账号登录。核验通过且有空位时，可能直接入席。";
    return words[phase.value][1];
  });
  const label = computed(() => {
    if (countdown.value > 0) return `${countdown.value} 秒后重试`;
    if (retryLogin.value) return "重新登录";
    if (invite.value && phase.value === "communityClosed") return "继续接受邀请";
    return words[phase.value][2];
  });
  let navigationTimer: number | undefined;
  let current: AbortController | undefined;
  let interval: number | undefined;
  let until = savedDeadline();
  // hidden 仅标记整页离开或首次在后台载入，不表示普通标签切换。
  let hidden = false;
  // 发起过整页跳转的邀请可以在真正离站后恢复。慢网络可能先触发八秒提示。
  let inviteRedirect = false;
  let inviteReturn: AbortController | undefined;
  let deferredHint: "invalidate" | "recheck" | "online" | undefined;
  let deferredSeat: (() => void) | undefined;
  let loggedIn = false;
  let closed = false;
  let pendingHint = false;
  let channel: BroadcastChannel | undefined;

  // 通知仅是重读提示。跨页复核不再广播，避免互相唤醒。
  function notify(message: "recheck" | "invalidate") {
    try {
      channel?.postMessage(message);
    } catch {
      // 通知不可用时，保留本页的服务端结果。
    }
  }
  function onHint({ data }: Pick<MessageEvent<unknown>, "data">) {
    if (closed || until > Date.now()) return;
    if (
      data === "invalidate" &&
      (phase.value === "interrupted" ||
        (checkRooms && invite.value && phase.value === "checking" && !checkSeat.value))
    ) {
      // 其他标签已经退出。即使旧读取随后才返回，也不能替新账号继续这份邀请。
      cancelCheck();
      window.clearTimeout(navigationTimer);
      phase.value = "AUTH_UNAVAILABLE";
    }
    if (hidden || document.hidden) {
      // 其他标签明确退出与普通切屏不同。先收回本页私有视图，再在前台读取实际会话。
      if (data === "invalidate" && inClub()) {
        enterClub.value = false;
        originalSeat.value = false;
        user.value = undefined;
        phase.value = "checking";
      }
      if (data === "invalidate" || (data === "recheck" && !deferredHint)) deferredHint = data;
      return;
    }
    if (invite.value) {
      if (data === "invalidate" && checkSeat.value) recheck();
      return;
    }
    if (data === "recheck") {
      if (phase.value === "checking") {
        pendingHint = true;
        return;
      }
      if (phase.value !== "SESSION_EXPIRED" && phase.value !== "UNAUTHORIZED") return;
    } else if (data === "invalidate") {
      if (!originalSeat.value && phase.value !== "ready" && phase.value !== "checking") return;
      // 本页的旧读取可能仍在途中。失效提示不决定登录结果。
      cancelCheck();
    } else return;
    void run("session", data);
  }
  function cancelCheck() {
    // 让已经发出的 GET 收完可能携带轮换 Cookie 的响应，但撤销其更新界面的资格。
    if (phase.value === "checking") {
      if (invite.value) current?.abort();
      current = undefined;
    }
  }

  async function verifySession(request: AbortController) {
    const { signal } = request;
    async function read() {
      pendingHint = false;
      // 没有可兑换引用时也可能读到原席，仍须固定首次本人。
      const seat = checkRooms && invite.value;
      const result = await api.session(signal, seat);
      if (seat && current === request && result.ok) {
        if (!result.invitationIntent || (seatIntent && seatIntent !== result.invitationIntent))
          return unavailableInvite();
        seatIntent = result.invitationIntent;
        // 回跳引用已交给本页查座，刷新会丢失本人绑定，沿用禁止自动重放的状态。
        invitation.mark("sent");
      }
      return result;
    }
    let result = await read();
    for (const delay of [150, 500]) {
      if (
        current !== request ||
        result.ok ||
        result.error.status !== 401 ||
        result.error.code !== "SESSION_EXPIRED"
      )
        break;
      await waitForRotation(delay, signal);
      if (current !== request) return;
      result = await read();
    }
    // 只合并最后一次读请求在途期间的通知，额外读取一次，不递归。
    if (
      current === request &&
      pendingHint &&
      !result.ok &&
      result.error.status === 401 &&
      (result.error.code === "SESSION_EXPIRED" || result.error.code === "UNAUTHORIZED")
    ) {
      signal.throwIfAborted();
      result = await read();
    }
    if (seatIntent && invite.value && !result.ok && result.error.status === 401)
      return unavailableInvite();
    return result;
  }

  function tick() {
    // 唤醒时只清过期记录，不覆盖另一次核验留下的更晚截止时间。
    const now = Date.now();
    if (until && until <= now) until = savedDeadline();
    countdown.value = Math.max(0, Math.ceil((until - now) / 1000));
    if (!countdown.value) window.clearInterval(interval);
  }
  function limit(deadline: number) {
    phase.value = "RATE_LIMITED";
    until = Math.max(until, deadline);
    try {
      sessionStorage.setItem(waitKey, String(until));
    } catch {
      // 倒计时不依赖存储成功。
    }
    window.clearInterval(interval);
    interval = window.setInterval(tick, 500);
    tick();
  }
  // 只消费已核验连接的本人同步结果。首次确认空席才可入席，送出后永远只读。
  function inspectSeat(allowJoin: boolean) {
    const check: SeatCheck = (occupied, sync) => {
      if (checkSeat.value !== check || current || closed || hidden) return;
      if (document.hidden) {
        // 只读查座回包到达后台时不兑换邀请，返回后用仍有效的连接重新查座。
        deferredSeat = () => {
          if (!closed && checkSeat.value === check && !current) sync();
        };
        return;
      }
      if (!occupied && allowJoin && api.restore && (invitation.locator || invitation.reference)) {
        void run("session", "page", sync);
        return;
      }
      checkSeat.value = undefined;
      if (occupied) {
        dismissInvite();
      } else {
        invitation.clear();
        enterClub.value = false;
        user.value = undefined;
        phase.value = "ROOM_UNAVAILABLE";
      }
    };
    checkSeat.value = check;
  }

  async function run(
    action: "session" | "begin" | "logout",
    source: "page" | "recheck" | "invalidate" = "page",
    sync?: () => void,
  ) {
    if (until) tick();
    if (current || closed || until) return;
    window.clearTimeout(navigationTimer);
    const request = new AbortController();
    // 授权后退既可能命中往返缓存，也可能重载文档。只合并该邀请的首次本人查询。
    inviteReturn =
      action === "session" && checkRooms && invite.value && source === "page" && !sync
        ? request
        : undefined;
    inviteRedirect = false;
    const retrying = phase.value === "interrupted";
    current = request;
    originalSeat.value = false;
    if (!sync) {
      user.value = undefined;
      phase.value = action === "begin" ? "signing" : action === "logout" ? "leaving" : "checking";
    }
    const timeout = window.setTimeout(() => request.abort(), 12000);
    try {
      if (action === "logout") {
        invitation.clear();
        await api.logout(request.signal);
        if (current !== request) return;
        request.signal.throwIfAborted();
        loggedIn = false;
        notify("invalidate");
        destination.value = "home";
        history.replaceState(null, "", "/");
        phase.value = "UNAUTHORIZED";
        return;
      }
      const recovering =
        (!checkRooms || sync) &&
        invite.value &&
        (invitation.locator || invitation.reference) &&
        api.restore;
      if (action === "begin") fresh = false;
      let result =
        action === "begin"
          ? await api.begin({ version, destination: destination.value }, invitation, request.signal)
          : recovering
            ? await recovering(invitation, request.signal, () => verifySession(request), seatIntent)
            : await verifySession(request);
      if (current !== request) return;
      if (
        sync &&
        result &&
        ("joined" in result || (!result.ok && result.error.code === "ROOM_UNAVAILABLE"))
      ) {
        // 包括写入后超时、丢包。只在原连接上确认本人席位，不重新定位或消费引用。
        invitation.clear();
        inspectSeat(false);
        sync();
        return;
      }
      // 未装配四桌通道的旧入口沿用原回跳。
      if (result && "joined" in result) {
        dismissInvite();
        enterClub.value = true;
        result = await verifySession(request);
        if (current !== request) return;
      }
      if (!(result && !result.ok && result.error.code === "ROOM_UNAVAILABLE"))
        request.signal.throwIfAborted();
      if (!result) {
        if (sync) throw new Unavailable();
        inviteRedirect = action === "begin" && checkRooms && invite.value;
        // 顶层导航被内置浏览器阻止时，提供可恢复入口。
        navigationTimer = window.setTimeout(() => {
          if (phase.value === "signing") phase.value = "AUTH_UNAVAILABLE";
        }, 8000);
        return;
      }
      if (!result.ok) {
        // 仅新定位到达时忽略上次取消。干净回跳地址仍展示本次取消。
        const code =
          result.error.code === "CANCELLED" && fresh && action === "session"
            ? "UNAUTHORIZED"
            : result.error.code;
        if (code === "RATE_LIMITED") {
          limit(retryTime(null, Date.now()));
          return;
        }
        if (code === "UNAUTHORIZED" && loggedIn && !invite.value && source !== "invalidate")
          phase.value = "SESSION_EXPIRED";
        else if (
          code === "ROOM_UNAVAILABLE" ||
          code === "UNAUTHORIZED" ||
          code === "CANCELLED" ||
          code === "SESSION_EXPIRED" ||
          code === "ROLE_REQUIRED" ||
          code === "BANNED"
        )
          phase.value = code;
        else phase.value = "AUTH_UNAVAILABLE";
        if (
          phase.value === "UNAUTHORIZED" &&
          invite.value &&
          !invitation.reference &&
          !invitation.locator
        )
          phase.value = "ROOM_UNAVAILABLE";
        if (code === "CANCELLED" || code === "BANNED" || code === "ROLE_REQUIRED")
          invitation.clear();
        if (phase.value === "ROOM_UNAVAILABLE") {
          invitation.clear();
          history.replaceState(null, "", "/invite");
        }
        if (source === "page" && loggedIn && (code === "BANNED" || code === "ROLE_REQUIRED")) {
          notify("invalidate");
        }
        if (phase.value !== "AUTH_UNAVAILABLE") loggedIn = false;
        return;
      }
      afterInvite.value = false;
      // 重载后自动查座。已被接管或手动退出的页面不再次争用连接。
      const enterOnLogin = checkRooms && !loggedIn && source === "page";
      loggedIn = true;
      if (source === "page" && action === "session") notify("recheck");
      if ((result.returnTo === "/invite" && !dismissed) || invite.value) {
        // 会话中的目的地不证明已入座。
        destination.value = "invite";
        history.replaceState(null, "", "/invite");
        if (!checkRooms || !seatIntent) {
          invitation.clear();
          phase.value = "ROOM_UNAVAILABLE";
          return;
        }
        inspectSeat(true);
        enterClub.value = true;
      } else if (enterOnLogin) enterClub.value = true;
      user.value = result.user;
      phase.value = "ready";
    } catch (error) {
      if (current !== request) {
        // 已失去界面更新资格的读取只能延长正在进行的保护，不能改变新身份。
        if (
          !closed &&
          error instanceof Unavailable &&
          error.retryAt > Math.max(Date.now(), until) &&
          (until > Date.now() || (hidden && !current && phase.value === "checking"))
        )
          limit(error.retryAt);
        return;
      }
      if (error instanceof Unavailable && error.retryAt > 0) limit(error.retryAt);
      else if (action === "logout") phase.value = "logoutFailed";
      else {
        phase.value = error instanceof CommunityClosed ? "communityClosed" : "AUTH_UNAVAILABLE";
        // 只恢复进桌前中断的本人读取。登录、退出、已绑定的邀请和入座都不能代发。
        if (
          checkRooms &&
          action === "session" &&
          source === "page" &&
          !loggedIn &&
          !sync &&
          !seatIntent &&
          (error instanceof TypeError || request.signal.aborted)
        ) {
          phase.value = "interrupted";
          // 网络切换不一定触发 online，也可能先于请求报错。仅首次中断补读一次。
          if (!retrying && globalThis.navigator?.onLine !== false) {
            navigationTimer = window.setTimeout(() => {
              if (globalThis.navigator?.onLine !== false) online();
            }, 1500);
          }
        }
      }
    } finally {
      window.clearTimeout(timeout);
      // 同一次后退可能紧跟同地址 popstate，即使这时邀请到期，也只读一次本人会话。
      if (inviteReturn === request)
        window.setTimeout(() => {
          if (inviteReturn === request) inviteReturn = undefined;
        }, 0);
      if (current === request) {
        current = undefined;
        if (sync && phase.value !== "ready") {
          checkSeat.value = undefined;
          user.value = undefined;
          enterClub.value = false;
        }
      }
    }
  }

  function leaveInvite() {
    if (current || countdown.value || checkSeat.value) return;
    dismissInvite();
    void run("session");
  }
  function dismissInvite() {
    dismissed = true;
    seatIntent = undefined;
    invitation.clear();
    fresh = false;
    history.replaceState(null, "", "/");
    destination.value = "home";
  }
  function act() {
    if (busy.value || countdown.value || checkSeat.value) return;
    switch (phase.value) {
      case "ROOM_UNAVAILABLE":
        leaveInvite();
        break;
      case "ready":
      case "logoutFailed":
        void run("logout");
        break;
      case "SESSION_EXPIRED":
      case "CANCELLED":
      case "UNAUTHORIZED":
      case "ROLE_REQUIRED":
        void run("begin");
        break;
      default:
        void run("session");
    }
  }
  // 仅合并一次缓存往返内，恢复可见后仍在途的本人读取。
  let cachedPage: { read?: AbortController } | undefined;
  function cancelSeatCheck() {
    if (!checkSeat.value) return;
    checkSeat.value = undefined;
    // 首次查座尚未发出入席请求，可在新连接上重查。已开始兑换则放弃旧意图。
    if (current) {
      current.abort();
      current = undefined;
      invitation.clear();
    }
    enterClub.value = false;
  }
  function inClub() {
    return (
      checkRooms && !checkSeat.value && ((user.value && enterClub.value) || originalSeat.value)
    );
  }
  function hide(event: PageTransitionEvent) {
    // 已就座的整页往返由同一房间连接静默同步，真正销毁文档由浏览器释放连接。
    if (inClub()) return;
    // 已离开本站，不能把在 Discord 花的时间算作浏览器拦截跳转。
    if (phase.value === "signing") window.clearTimeout(navigationTimer);
    cachedPage = event.persisted ? {} : undefined;
    hidden = true;
    // 未完成的邀请不能在另一份文档或换号后继续兑换。
    enterClub.value = false;
    originalSeat.value = false;
    cancelSeatCheck();
    if (!invite.value || checkRooms) cancelCheck();
    if (phase.value === "ready") {
      user.value = undefined;
      phase.value = "checking";
    }
  }
  function restore(event?: PageTransitionEvent) {
    if (inClub()) return;
    if (event) {
      const same = event.persisted && !hidden && current && cachedPage?.read === current;
      cachedPage = undefined;
      if (same) return;
    }
    if ((!hidden && !event?.persisted) || document.hidden) return;
    hidden = false;
    tick();
    if (
      phase.value === "ROOM_UNAVAILABLE" ||
      phase.value === "communityClosed" ||
      phase.value === "logoutFailed" ||
      phase.value === "RATE_LIMITED"
    )
      return;
    // 从授权页后退时仅查本人会话。旧入口查会话可能直接兑换，仍须本人重试。
    const fromLogin = invite.value && inviteRedirect && !current;
    if (fromLogin) phase.value = "checking";
    else if (invite.value && phase.value === "signing" && !current)
      phase.value = checkRooms ? "checking" : "AUTH_UNAVAILABLE";
    if (invite.value && (phase.value !== "checking" || current)) return;
    cancelCheck();
    if (phase.value === "signing") {
      current?.abort();
      current = undefined;
    }
    start();
    if (cachedPage && phase.value === "checking" && current) cachedPage.read = current;
  }
  function online() {
    if (phase.value !== "interrupted" || originalSeat.value) return;
    // 后台登录提示不足以恢复断网的首读，明确注销仍优先。
    if (deferredHint === "invalidate") return;
    if (document.hidden || hidden) deferredHint = "online";
    else void run("session");
  }
  function visibility() {
    if (document.hidden || closed) return;
    tick();
    const hint = deferredHint;
    deferredHint = undefined;
    if (hidden) restore();
    else if (hint === "online") online();
    else if (hint) onHint({ data: hint });
    const seat = deferredSeat;
    deferredSeat = undefined;
    seat?.();
  }
  function navigation() {
    // 往返缓存恢复后可能紧跟同一大厅地址的历史事件。真正的邀请和授权返回仍解析新入口。
    if (
      inClub() &&
      !invite.value &&
      location.pathname === "/" &&
      !location.search &&
      !location.hash
    )
      return;
    if (
      inviteReturn &&
      invite.value &&
      location.pathname === "/invite" &&
      !location.search &&
      !location.hash
    )
      return;
    inviteReturn = undefined;
    window.clearTimeout(navigationTimer);
    cancelSeatCheck();
    cancelCheck();
    const entry = cleanEntry();
    afterInvite.value = entry.returned;
    destination.value = entry.destination;
    invitation = entry.entry;
    seatIntent = undefined;
    fresh = !!invitation.locator;
    dismissed = false;
    current?.abort();
    current = undefined;
    if (phase.value !== "RATE_LIMITED") start();
  }
  function start() {
    if (invitation.manual) phase.value = "AUTH_UNAVAILABLE";
    else if (invitation.login) phase.value = "UNAUTHORIZED";
    else void run("session");
  }
  onMounted(() => {
    try {
      channel = new BroadcastChannel("odysseia.session.v1");
      channel.onmessage = onHint;
    } catch {
      // 不支持跨页通道的内置浏览器仍可通过前台恢复和限次复核同步。
    }
    if (until) limit(until);
    if (document.hidden) hidden = true;
    else if (!until) start();
    window.addEventListener("online", online);
    window.addEventListener("popstate", navigation);
    window.addEventListener("pageshow", restore);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
  });
  onUnmounted(() => {
    closed = true;
    channel?.close();
    channel = undefined;
    window.clearTimeout(navigationTimer);
    current?.abort();
    current = undefined;
    window.clearInterval(interval);
    window.removeEventListener("online", online);
    window.removeEventListener("popstate", navigation);
    window.removeEventListener("pageshow", restore);
    window.removeEventListener("pagehide", hide);
    document.removeEventListener("visibilitychange", visibility);
  });
  function recheck() {
    // 房间连接被拒后只复核本人，不自动重新争用连接。
    enterClub.value = false;
    if (checkSeat.value) {
      cancelSeatCheck();
      dismissInvite();
    }
    if (closed || current || phase.value !== "ready") return;
    if (document.hidden) deferredHint = "invalidate";
    else if (!hidden) void run("session");
  }
  return {
    checkSeat,
    enterClub,
    originalSeat,
    recheck,
    user,
    phase,
    busy,
    invite,
    title,
    summary,
    label,
    countdown,
    act,
    leaveInvite,
  };
}
