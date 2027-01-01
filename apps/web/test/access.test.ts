import { webPaths as api, version } from "@odysseia/core";
import { afterEach, expect, it, vi } from "vitest";
import { createRenderer, h, onMounted, onUnmounted } from "vue";
import { useAccess } from "../src/access.js";
import { gateway } from "../src/gateway.js";
import { Invitation } from "../src/invitation.js";
import { useRoom } from "../src/live.js";

const io = vi.hoisted(() => vi.fn());
vi.mock(import.meta.resolve("socket.io-client"), () => ({ io }));

// 在内存宿主中挂载真实入口，地址、存储和所有请求只使用本标签的合成数据。
const { render } = createRenderer<object, object>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  parentNode: () => null,
  nextSibling: () => null,
  patchProp() {},
  insert() {},
  remove() {},
  setText() {},
  setElementText() {},
});
const root = {};
// 与大厅相同，在子组件的 setup 中建立四桌连接。
const Probe = {
  setup() {
    const room = useRoom(() => {}, false, "four");
    onMounted(room.start);
    onUnmounted(room.stop);
    return () => null;
  },
};
const ok = { version, requestId: "test", ok: true };
const bootstrap = () => Response.json({ ...ok, csrfToken: "sample", restoreWithSession: true });
const closed = () =>
  new Response(null, { status: 503, headers: { "X-Odysseia-Community": "closed" } });
const guest = (checked = false) =>
  Response.json(
    { ...ok, ok: false, error: { code: "UNAUTHORIZED", status: 401, message: "内部样例" } },
    { status: 401, headers: { "X-Session-Checked": checked ? "1" : "0" } },
  );
const site = "https://games.example.invalid";
const authorization = () => {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("redirect_uri", site + api.callback);
  return Response.json({ ...ok, authorizationUrl: url.href });
};
const success = () =>
  Response.json({ ...ok, returnTo: "/", user: { displayName: "隔离玩家", avatarUrl: null } });
const seat = (key = "A") =>
  Response.json({
    ...ok,
    returnTo: "/",
    user: { displayName: "隔离玩家", avatarUrl: null },
    invitationIntent: key.repeat(43),
  });
const reference = "R".repeat(43);
const invite = `/invite#locator=${"a".repeat(43)}`;
const waitKey = "odysseia.web.retryAt";

function browser() {
  vi.useFakeTimers();
  io.mockReturnValue({
    on() {},
    connect() {},
    removeAllListeners() {
      return this;
    },
    disconnect() {},
  });
  const url = new URL(site);
  const storage = new Map<string, string>();
  const request = vi.fn<(path: string, init: RequestInit) => Promise<Response>>();
  const assign = vi.fn();
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("sessionStorage", {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => storage.set(name, value),
    removeItem: (name: string) => storage.delete(name),
  });
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("location", url);
  vi.stubGlobal("history", {
    replaceState: (_data: unknown, _title: string, path: string) => {
      url.href = new URL(path, url).href;
    },
  });
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      location: { assign },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    }),
  );
  async function open(path = "/", checkRooms = false, club = false) {
    render(null, root);
    url.href = new URL(path, url).href;
    let view!: ReturnType<typeof useAccess>;
    render(
      h({
        setup() {
          view = useAccess(gateway, checkRooms);
          return () => (club && view.user.value && view.enterClub.value ? h(Probe) : null);
        },
      }),
      root,
    );
    // 子组件挂载后还会消费一次异步响应体，等到下一次计时任务。
    await vi.advanceTimersByTimeAsync(club ? 1 : 0);
    return view;
  }
  return {
    request,
    assign,
    open,
    url,
    storage,
    paths: () => request.mock.calls.map(([path]) => path),
  };
}
afterEach(() => {
  render(null, root);
  io.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function sessionHints() {
  let signal!: (data: string) => void;
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage?: (e: { data: string }) => void;
      constructor() {
        signal = (data) => this.onmessage?.({ data });
      }
      close() {}
      postMessage() {}
    },
  );
  return (data: string) => signal(data);
}

it("后台收到明确退出通知立即收回旧桌，重回前台只核验一次", async () => {
  const { open, request, paths } = browser();
  const signal = sessionHints();
  request
    .mockResolvedValueOnce(success())
    .mockResolvedValueOnce(bootstrap())
    .mockResolvedValueOnce(guest(true));
  const page = await open("/", true, true);
  Object.assign(document, { hidden: true });
  document.dispatchEvent(new Event("visibilitychange"));
  signal("recheck");
  expect(page.enterClub.value).toBe(true);
  signal("invalidate");
  expect(page.enterClub.value).toBe(false);
  expect(page.user.value).toBeUndefined();
  expect(paths()).toEqual([api.session, api.bootstrap]);
  Object.assign(document, { hidden: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(10);
  expect(paths()).toEqual([api.session, api.bootstrap, api.session]);
  expect(page.phase.value).toBe("UNAUTHORIZED");
});

it("反复切屏与普通锁屏保留同一位用户和大厅连接，不重读身份或重握手", async () => {
  const { request, open, paths } = browser();
  request.mockResolvedValueOnce(success()).mockResolvedValueOnce(bootstrap());
  const page = await open("/", true, true);
  const user = page.user.value;
  const disconnect = vi.spyOn(io.mock.results[0]?.value, "disconnect");
  for (const hidden of [true, true, false, false, true, false]) {
    Object.assign(document, { hidden });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(hidden ? 120000 : 50);
    expect(page.user.value).toBe(user);
    expect(page.enterClub.value).toBe(true);
    expect(page.phase.value).toBe("ready");
  }
  expect(paths()).toEqual([api.session, api.bootstrap]);
  expect(io).toHaveBeenCalledOnce();
  expect(disconnect).not.toHaveBeenCalled();
});

it("往返缓存返回后同址历史事件保留牌桌，页面收回后重载仍自动查座", async () => {
  const { request, open, paths } = browser();
  request.mockResolvedValueOnce(success()).mockResolvedValueOnce(bootstrap());
  const page = await open("/", true, true);
  window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
  await vi.advanceTimersByTimeAsync(200);
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  window.dispatchEvent(new Event("popstate"));
  expect(page.phase.value).toBe("ready");
  await vi.advanceTimersByTimeAsync(0);
  expect([page.phase.value, page.enterClub.value]).toEqual(["ready", true]);
  expect(paths()).toEqual([api.session, api.bootstrap]);
  request.mockResolvedValueOnce(success()).mockResolvedValueOnce(bootstrap());
  const reloaded = await open("/", true, true);
  expect(reloaded.enterClub.value).toBe(true);
  expect(io).toHaveBeenCalledTimes(2);
  expect(paths()).toEqual([api.session, api.bootstrap, api.session, api.bootstrap]);
});

it("首次后台加载只在可见后核验一次，回到前台不会丢掉在途结果", async () => {
  const { request, open, paths } = browser();
  Object.assign(document, { hidden: true });
  let finish!: (r: Response) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  request.mockResolvedValueOnce(bootstrap());
  const page = await open("/", true, true);
  expect(paths()).toEqual([]);
  for (const hidden of [false, true, false]) {
    Object.assign(document, { hidden });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  }
  finish(success());
  await vi.advanceTimersByTimeAsync(0);
  expect(page.enterClub.value).toBe(true);
  expect(paths()).toEqual([api.session, api.bootstrap]);
});

it.each(["邀请", "只查原席", "大厅"] as const)("%s握手仅在查座时带首次本人绑定", async (mode) => {
  const { open, request, paths } = browser();
  const normal = mode === "大厅";
  request.mockResolvedValueOnce(normal ? success() : seat()).mockResolvedValueOnce(bootstrap());
  const page = await open(normal ? "/" : mode === "邀请" ? invite : "/invite", true, true);
  expect(page.enterClub.value).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.session, api.bootstrap]);
  expect(io).toHaveBeenCalledOnce();
  expect(io.mock.calls[0]?.[0].auth).toEqual({
    csrfToken: "sample",
    ...(normal ? {} : { invitationIntent: "A".repeat(43) }),
  });
});

it("四桌首次核验自动进厅，返回和前台复核不抢回连接，仍可注销", async () => {
  const { request, open, paths, assign } = browser();
  request.mockResolvedValueOnce(success()).mockResolvedValueOnce(bootstrap());
  const page = await open("/", true, true);
  expect(io).toHaveBeenCalledOnce();
  request.mockResolvedValueOnce(success()).mockResolvedValueOnce(success());
  page.recheck();
  page.recheck();
  await vi.advanceTimersByTimeAsync(0);
  expect(page.enterClub.value).toBe(false);
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(0);
  expect([page.phase.value, page.enterClub.value]).toEqual(["ready", false]);
  expect(paths()).toEqual([api.session, api.bootstrap, api.session, api.session]);
  request.mockResolvedValueOnce(bootstrap()).mockResolvedValueOnce(Response.json(ok));
  page.act();
  await vi.advanceTimersByTimeAsync(0);
  expect(page.phase.value).toBe("UNAUTHORIZED");
  expect(paths().slice(4)).toEqual([api.bootstrap, api.logout]);
  expect(page.summary.value).not.toMatch(/内测资格|名单|参与资格/);
  expect(io).toHaveBeenCalledOnce();
  expect(assign).not.toHaveBeenCalled();
});

it("四桌缺少指定身份组时只提示资格，不发起握手或重复授权", async () => {
  const { request, open, paths, assign } = browser();
  request.mockResolvedValueOnce(
    Response.json(
      { ...ok, ok: false, error: { code: "ROLE_REQUIRED", status: 403 } },
      { status: 403 },
    ),
  );
  const page = await open("/", true, true);
  expect(page.phase.value).toBe("ROLE_REQUIRED");
  expect(page.enterClub.value).toBe(false);
  expect(page.summary.value).toContain("身份组");
  expect(paths()).toEqual([api.session]);
  expect(io).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});

it("首读报错前网络已恢复，不等下一次联网通知就回原桌", async () => {
  const { request, paths, open, assign } = browser();
  request
    .mockImplementationOnce(async () => {
      window.dispatchEvent(new Event("online"));
      throw new TypeError("网络切换");
    })
    .mockResolvedValueOnce(success());
  const page = await open("/", true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(paths()).toEqual([api.session]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(page.enterClub.value).toBe(true);
  expect(paths()).toEqual([api.session, api.session]);
  expect(assign).not.toHaveBeenCalled();
});

it("首读连续断网只定时补读一次，仍可在真正联网后继续", async () => {
  const { request, paths, open } = browser();
  request
    .mockRejectedValueOnce(new TypeError("网络错误"))
    .mockRejectedValueOnce(new TypeError("仍未恢复"))
    .mockResolvedValueOnce(success());
  const page = await open("/", true);
  await vi.advanceTimersByTimeAsync(60000);
  expect(paths()).toEqual([api.session, api.session]);
  expect(page.title.value).toBe("连接暂时中断");
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(3000);
  expect(page.enterClub.value).toBe(true);
  expect(paths()).toEqual([api.session, api.session, api.session]);
});

it("离线时不定时唤醒，其他标签退出后不继续查座", async () => {
  const { request, paths, open } = browser();
  const signal = sessionHints();
  vi.stubGlobal("navigator", { onLine: false });
  request.mockRejectedValueOnce(new TypeError("离线")).mockResolvedValueOnce(seat());
  const page = await open(invite, true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(paths()).toEqual([api.session]);
  signal("invalidate");
  vi.stubGlobal("navigator", { onLine: true });
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(3000);
  expect(paths()).toEqual([api.session]);
  expect(page.checkSeat.value).toBeUndefined();
});

it.each(["失败", "成功"])("邀请首读在另一页退出后才%s，不自动查座或绑到新账号", async (outcome) => {
  const { request, paths, open } = browser();
  const signal = sessionHints();
  let settle!: () => void;
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          settle = () => (outcome === "成功" ? resolve(seat()) : reject(new TypeError("短断")));
        }),
    )
    .mockResolvedValueOnce(seat("B"));
  const page = await open(invite, true);
  signal("invalidate");
  settle();
  await vi.advanceTimersByTimeAsync(3000);
  expect(paths()).toEqual([api.session]);
  expect(page.checkSeat.value).toBeUndefined();
  expect(page.user.value).toBeUndefined();
  page.act();
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.session, api.session]);
  expect(page.checkSeat.value).toBeTypeOf("function");
});

it("载入原桌时断网，网络恢复后仅补读本人会话，不重登、不重发邀请", async () => {
  const { request, paths, open, assign } = browser();
  const signal = sessionHints();
  request.mockRejectedValueOnce(new TypeError("断网")).mockResolvedValueOnce(success());
  const page = await open("/", true);
  expect(page.title.value).toBe("连接暂时中断");
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  signal("recheck");
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("online"));
  expect(paths()).toEqual([api.session]);
  Object.defineProperty(document, "hidden", { value: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
  expect(page.enterClub.value).toBe(true);
  expect(page.phase.value).toBe("ready");
  window.dispatchEvent(new Event("online"));
  expect(paths()).toEqual([api.session, api.session]);
  expect(assign).not.toHaveBeenCalled();
});

it("邀请首次查座遇断网可补读，后续断网不自动重发授权或兑换请求", async () => {
  const { request, paths, open, assign } = browser();
  request
    .mockRejectedValueOnce(new TypeError("断网"))
    .mockResolvedValueOnce(seat())
    .mockRejectedValueOnce(new TypeError("断网"));
  const page = await open(invite, true);
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(0);
  expect(page.phase.value).toBe("ready");
  expect(paths()).toEqual([api.session, api.session]);
  const sync = vi.fn();
  page.checkSeat.value?.(false, sync);
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(3000);
  expect(paths()).toEqual([api.session, api.session, api.bootstrap]);
  expect(assign).not.toHaveBeenCalled();
});

it("主动授权断网、明确停服或收到限流时网络恢复不代替本人重试", async () => {
  const { request, paths, open, assign } = browser();
  request
    .mockResolvedValueOnce(guest())
    .mockRejectedValueOnce(new TypeError("断网"))
    .mockResolvedValueOnce(closed())
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "20" } }));
  let page = await open("/", true);
  page.act();
  await vi.advanceTimersByTimeAsync(0);
  for (const phase of ["AUTH_UNAVAILABLE", "communityClosed", "RATE_LIMITED"]) {
    if (phase !== "AUTH_UNAVAILABLE") page = await open("/", true);
    expect(page.phase.value).toBe(phase);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(paths()).toEqual([api.session, api.bootstrap, api.session, api.session]);
  expect(assign).not.toHaveBeenCalled();
});

it("主动关闭只检查开放状态，断网或普通 503 允许手动重试", async () => {
  const { request, open, paths, assign } = browser();
  request
    .mockResolvedValueOnce(closed())
    .mockRejectedValueOnce(new TypeError("离线"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(guest());
  const page = await open();
  expect([page.title.value, page.label.value]).toEqual(["正式服暂未开放", "检查开放状态"]);
  for (const phase of ["AUTH_UNAVAILABLE", "AUTH_UNAVAILABLE", "UNAUTHORIZED"]) {
    page.act();
    page.act();
    await vi.advanceTimersByTimeAsync(0);
    expect(page.phase.value).toBe(phase);
  }
  expect(page.title.value).toBe("欢迎入席");
  expect(paths()).toEqual(Array(4).fill(api.session));
  expect(assign).not.toHaveBeenCalled();
});

it.each(["缓存返回", "缓存和历史事件", "跳转缓慢", "重新载入", "入口到期"] as const)(
  "授权页未打开就后退 · %s只读本人，未到期一次点击用原入口重新登录",
  async (mode) => {
    const { request, open, paths, assign, url, storage } = browser();
    request
      .mockResolvedValueOnce(guest())
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(Response.json({ ...ok, invitationRef: reference }))
      .mockResolvedValueOnce(authorization())
      .mockResolvedValueOnce(guest());
    let page = await open(invite, true);
    page.act();
    await vi.advanceTimersByTimeAsync(0);
    const initial = [api.session, api.bootstrap, api.locate, api.begin];
    expect(paths()).toEqual(initial);
    expect(assign).toHaveBeenCalledOnce();
    if (mode === "跳转缓慢") {
      await vi.advanceTimersByTimeAsync(8001);
      expect(page.phase.value).toBe("AUTH_UNAVAILABLE");
      document.dispatchEvent(new Event("visibilitychange"));
      expect(paths()).toEqual(initial);
    }
    window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
    await vi.advanceTimersByTimeAsync(mode === "入口到期" ? 600000 : 9000);
    if (mode === "重新载入") page = await open("/invite", true);
    else {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
      if (mode === "缓存和历史事件" || mode === "入口到期")
        window.dispatchEvent(new Event("popstate"));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(paths()).toEqual([...initial, api.session]);
    expect(assign).toHaveBeenCalledOnce();
    expect(url.pathname + url.search + url.hash).toBe("/invite");
    expect(page.enterClub.value).toBe(false);
    if (mode === "入口到期") {
      expect(page.phase.value).toBe("ROOM_UNAVAILABLE");
      expect(page.summary.value).toContain("我的房间");
      expect(storage.size).toBe(0);
      return;
    }
    expect(page.title.value).toBe("登录未完成");
    expect(page.summary.value).toMatch(/网络.*我的房间/);
    expect(page.label.value).toBe("重新登录");
    request.mockResolvedValueOnce(bootstrap()).mockResolvedValueOnce(authorization());
    page.act();
    page.act();
    await vi.advanceTimersByTimeAsync(0);
    expect(paths()).toEqual([...initial, api.session, api.bootstrap, api.begin]);
    expect(assign).toHaveBeenCalledTimes(2);
    const init = request.mock.calls.at(-1)?.[1];
    expect(JSON.parse(String(init?.body))).toEqual({ version, destination: "invite" });
    expect(new Headers(init?.headers).get("X-Invitation-Ref")).toBe(reference);
  },
);

it.each([59999, 60000])("重载邀请后同址历史事件保留首读限流时长（%i 毫秒）", async (ms) => {
  const { request, open, paths, assign } = browser();
  const entry = new Invitation(null);
  entry.remember(reference, Date.now() + 60000);
  entry.mark("return");
  await vi.advanceTimersByTimeAsync(ms);
  let reply!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => {
    reply = resolve;
  });
  request.mockReturnValueOnce(first).mockResolvedValue(guest());
  const page = await open("/invite", true);
  window.dispatchEvent(new Event("popstate"));
  reply(new Response(null, { status: 429, headers: { "Retry-After": "23" } }));
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.session]);
  expect(page.label.value).toBe("23 秒后重试");
  expect(assign).not.toHaveBeenCalled();
});

it("邀请回到首页仍是匿名 401，提示核对账号并从本人房间进入，不推断拒绝原因", async () => {
  const { request, open, storage, paths, assign, url } = browser();
  const entry = new Invitation(null);
  entry.remember(reference, Date.now() + 60000);
  request.mockResolvedValueOnce(bootstrap()).mockResolvedValueOnce(authorization());
  const invited = await open("/invite");
  invited.act();
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.bootstrap, api.begin]);
  expect(
    new Headers(request.mock.calls[1]?.[1].headers).get("X-Invitation-Ref") === reference,
  ).toBe(true);
  expect(assign).toHaveBeenCalledOnce();
  assign.mockClear();
  request.mockClear();
  request
    .mockResolvedValueOnce(guest())
    .mockResolvedValueOnce(bootstrap())
    .mockResolvedValueOnce(authorization());
  const page = await open();
  expect(page.title.value).toBe("登录未完成");
  expect(page.summary.value).toMatch(/账号.*身份组.*我的房间/);
  expect(page.summary.value).not.toMatch(/内测资格|名单|内部样例|R{43}/);
  expect(page.label.value).toBe("重新登录");
  expect(page.invite.value || page.enterClub.value || page.originalSeat.value).toBe(false);
  expect(storage.size).toBe(0);
  expect(url.pathname).toBe("/");
  expect(paths()).toEqual([api.session]);
  page.act();
  page.act();
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.session, api.bootstrap, api.begin]);
  const init = request.mock.calls[2]?.[1];
  expect(JSON.parse(String(init?.body))).toEqual({ version, destination: "home" });
  expect(new Headers(init?.headers).has("X-Invitation-Ref")).toBe(false);
  expect(assign).toHaveBeenCalledOnce();
});

it("邀请遇停服和连接中断后由本人继续，保留未发送的定位且不会重复兑换", async () => {
  const { request, open, paths, assign } = browser();
  request
    .mockResolvedValueOnce(closed())
    .mockRejectedValueOnce(new TypeError("离线"))
    .mockResolvedValueOnce(bootstrap())
    .mockResolvedValueOnce(Response.json({ ...ok, invitationRef: reference }))
    .mockResolvedValueOnce(guest(true));
  const page = await open(invite);
  expect(page.label.value).toBe("继续接受邀请");
  expect(page.summary.value).toContain("直接入席");
  page.act();
  await vi.advanceTimersByTimeAsync(0);
  expect(page.label.value).toBe("重试");
  expect(page.summary.value).toContain("直接入席");
  expect(paths()).toEqual([api.bootstrap, api.bootstrap]);
  page.act();
  page.act();
  await vi.advanceTimersByTimeAsync(0);
  expect(page.title.value).toBe("接受房间邀请");
  expect(paths()).toEqual([api.bootstrap, api.bootstrap, api.bootstrap, api.locate, api.restore]);
  expect(assign).not.toHaveBeenCalled();
});

it.each(["过期", "尚未授权", "仅待重试", "地址带参"] as const)(
  "%s时首页不误报授权失败",
  async (mode) => {
    const { request, open, storage, paths } = browser();
    const entry = new Invitation(null);
    entry.remember(reference, Date.now() + 60000);
    if (mode !== "尚未授权") entry.mark(mode === "仅待重试" ? "retry" : "return");
    if (mode === "过期") vi.advanceTimersByTime(60000);
    request.mockResolvedValueOnce(guest());
    const page = await open(mode === "地址带参" ? "/?from=invite" : "/");
    expect(page.title.value).toBe("欢迎入席");
    expect(page.label.value).toBe("使用 Discord 登录");
    expect(paths()).toEqual([api.session]);
    expect(storage.size).toBe(0);
  },
);

it("授权取消时保留服务端的取消提示，清除原引用", async () => {
  const { request, open, storage, paths } = browser();
  const entry = new Invitation(null);
  entry.remember(reference, Date.now() + 60000);
  entry.mark("return");
  request.mockResolvedValueOnce(
    Response.json({ ...ok, ok: false, error: { code: "CANCELLED", status: 400 } }, { status: 400 }),
  );
  const page = await open();
  expect([page.title.value, page.label.value]).toEqual(["已取消授权", "重新授权"]);
  expect(paths()).toEqual([api.session]);
  expect(storage.size).toBe(0);
});

it("成功回到邀请路径只恢复一次，重读本人后进入大厅", async () => {
  const { request, open, storage, paths, url } = browser();
  const entry = new Invitation(null);
  entry.remember(reference, Date.now() + 60000);
  entry.mark("return");
  request
    .mockResolvedValueOnce(bootstrap())
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(success());
  const page = await open("/invite");
  expect([page.phase.value, page.enterClub.value, url.pathname]).toEqual(["ready", true, "/"]);
  expect(paths()).toEqual([api.bootstrap, api.restore, api.session]);
  expect(storage.size).toBe(0);
});

it.each(["重开链接", "入席在途刷新"] as const)("四桌%s查到本人原席，零兑换零入席", async (mode) => {
  const { request, open, storage, paths, url, assign } = browser();
  if (mode === "入席在途刷新") {
    const entry = new Invitation(null);
    entry.remember(reference, Date.now() + 60000);
    entry.mark("sent");
  }
  request.mockResolvedValueOnce(seat());
  const page = await open(mode === "重开链接" ? invite : "/invite", true);
  const sync = vi.fn();
  const check = page.checkSeat.value;
  expect(check).toBeDefined();
  check?.(true, sync);
  check?.(false, sync);
  expect([page.enterClub.value, page.invite.value, url.pathname]).toEqual([true, false, "/"]);
  expect(page.checkSeat.value).toBeUndefined();
  expect(paths()).toEqual([api.session]);
  expect(storage.size).toBe(0);
  expect(sync).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});

it.each(["成功", "丢包已入席", "丢包无席", "超时已入席"] as const)(
  "四桌先确认空席，入席%s后只复核本人，不重放",
  async (outcome) => {
    const { request, open, paths, storage, assign } = browser();
    request
      .mockResolvedValueOnce(seat())
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(Response.json({ ...ok, invitationRef: reference }));
    if (outcome === "成功") request.mockResolvedValueOnce(Response.json(ok));
    else if (outcome === "超时已入席")
      request.mockImplementationOnce(
        (_path, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new TypeError("超时")));
          }),
      );
    else request.mockRejectedValueOnce(new TypeError("离线"));
    const page = await open(invite, true);
    const sync = vi.fn();
    const first = page.checkSeat.value;
    expect(paths()).toEqual([api.session]);
    first?.(false, sync);
    first?.(false, sync);
    await vi.advanceTimersByTimeAsync(0);
    if (outcome === "超时已入席") {
      expect(paths().at(-1)).toBe(api.restore);
      await vi.advanceTimersByTimeAsync(11999);
      expect(sync).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(sync).toHaveBeenCalledOnce();
    expect(storage.size).toBe(0);
    first?.(false, sync);
    const seated = outcome !== "丢包无席";
    page.checkSeat.value?.(seated, sync);
    expect(page.phase.value).toBe(seated ? "ready" : "ROOM_UNAVAILABLE");
    expect(page.enterClub.value).toBe(seated);
    expect(!!page.user.value).toBe(seated);
    expect(page.checkSeat.value).toBeUndefined();
    expect(paths()).toEqual([api.session, api.bootstrap, api.locate, api.restore]);
    expect(new Headers(request.mock.calls[0]?.[1].headers).get("X-Invitation-Ref")).toBe("seat");
    expect(new Headers(request.mock.calls[3]?.[1].headers).get("X-Invitation-Ref")).toBe(
      `${reference}.${"A".repeat(43)}`,
    );
    expect(sync).toHaveBeenCalledOnce();
    expect(assign).not.toHaveBeenCalled();
  },
);

it.each(["首次查座", "入席已发"] as const)(
  "四桌%s时切屏，旧回调失效，前台重查只允许一次入席",
  async (stage) => {
    const { request, open, paths, storage } = browser();
    let finish!: (response: Response) => void;
    const sent = stage === "入席已发";
    request.mockResolvedValueOnce(seat());
    if (!sent) request.mockResolvedValueOnce(seat());
    request
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(Response.json({ ...ok, invitationRef: reference }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    if (sent) request.mockResolvedValueOnce(seat());
    const page = await open(invite, true);
    const sync = vi.fn();
    const first = page.checkSeat.value;
    if (sent) first?.(false, sync);
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pagehide"));
    if (sent) finish(Response.json(ok));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.user.value).toBeUndefined();
    expect(storage.size).toBe(0);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);
    first?.(false, sync);
    expect(paths().filter((p) => p === api.restore)).toHaveLength(sent ? 1 : 0);
    page.checkSeat.value?.(false, sync);
    if (!sent) {
      await vi.advanceTimersByTimeAsync(0);
      finish(Response.json(ok));
      await vi.advanceTimersByTimeAsync(0);
      page.checkSeat.value?.(true, sync);
    }
    expect(page.phase.value).toBe(sent ? "ROOM_UNAVAILABLE" : "ready");
    const join = [api.bootstrap, api.locate, api.restore];
    expect(paths()).toEqual(
      sent ? [api.session, ...join, api.session] : [api.session, api.session, ...join],
    );
    expect(sync).toHaveBeenCalledTimes(sent ? 0 : 1);
  },
);

it("查座锁定首次本人，切回页面读到同名异户后终止旧邀请", async () => {
  const { request, open, paths, storage, assign } = browser();
  request.mockResolvedValueOnce(seat("A")).mockResolvedValueOnce(seat("B"));
  const page = await open(invite, true);
  const stale = page.checkSeat.value;
  expect(stale).toBeDefined();
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(0);
  stale?.(false, vi.fn());
  page.checkSeat.value?.(false, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.session, api.session]);
  expect(page.phase.value).toBe("ROOM_UNAVAILABLE");
  expect(storage.size).toBe(0);
  expect(assign).not.toHaveBeenCalled();
});

it("四桌缺少查座绑定时不能退回旧版兑换", async () => {
  const { request, open, paths } = browser();
  request.mockResolvedValueOnce(success());
  const page = await open(invite, true);
  expect(page.phase.value).toBe("ROOM_UNAVAILABLE");
  expect(page.checkSeat.value).toBeUndefined();
  expect(paths()).toEqual([api.session]);
});

it("首次查座后前台失去身份，旧邀请不能携带到另一次授权", async () => {
  const { request, open, paths, storage } = browser();
  request.mockResolvedValueOnce(seat()).mockResolvedValueOnce(guest());
  const page = await open(invite, true);
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(0);
  expect(page.phase.value).toBe("ROOM_UNAVAILABLE");
  expect(storage.size).toBe(0);
  expect(paths()).toEqual([api.session, api.session]);
});

it("授权回跳查座后刷新，旧引用不能自动续给新账号", async () => {
  const { request, open, paths } = browser();
  const entry = new Invitation(null);
  entry.remember(reference, Date.now() + 60000);
  entry.mark("return");
  request.mockResolvedValueOnce(seat()).mockResolvedValueOnce(seat("B"));
  const original = await open("/invite", true);
  expect(original.checkSeat.value).toBeDefined();
  const reloaded = await open("/invite", true);
  reloaded.checkSeat.value?.(false, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.session, api.session]);
  expect(reloaded.phase.value).toBe("ROOM_UNAVAILABLE");
});

it("已定位邀请被拒后只同步一次原席，不能重新定位或重投", async () => {
  const { request, open, paths, storage } = browser();
  const entry = new Invitation(null);
  entry.remember(reference, Date.now() + 60000);
  entry.mark("return");
  request
    .mockResolvedValueOnce(seat())
    .mockResolvedValueOnce(bootstrap())
    .mockResolvedValueOnce(
      Response.json(
        { ...ok, ok: false, error: { code: "ROOM_UNAVAILABLE", status: 403 } },
        { status: 403 },
      ),
    );
  const page = await open("/invite", true);
  const first = page.checkSeat.value;
  const sync = vi.fn();
  first?.(false, sync);
  await vi.advanceTimersByTimeAsync(0);
  first?.(false, sync);
  page.checkSeat.value?.(false, sync);
  expect(sync).toHaveBeenCalledOnce();
  expect(page.phase.value).toBe("ROOM_UNAVAILABLE");
  expect(paths()).toEqual([api.session, api.bootstrap, api.restore]);
  expect(new Headers(request.mock.calls[2]?.[1].headers).get("X-Invitation-Ref")).toBe(
    `${reference}.${"A".repeat(43)}`,
  );
  expect(storage.size).toBe(0);
});

it.each(["原页换号", "刷新换号", "原页同户"] as const)(
  "已绑定的邀请限流后%s仅允许原本人手动再试",
  async (mode) => {
    const { request, open, paths } = browser();
    request
      .mockResolvedValueOnce(seat())
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(Response.json({ ...ok, invitationRef: reference }))
      .mockResolvedValueOnce(
        Response.json(
          { ...ok, ok: false, error: { status: 429, code: "RATE_LIMITED" } },
          { status: 429, headers: { "Retry-After": "2" } },
        ),
      )
      .mockResolvedValueOnce(seat(mode === "原页同户" ? "A" : "B"))
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(Response.json(ok));
    let page = await open(invite, true);
    page.checkSeat.value?.(false, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(page.phase.value).toBe("RATE_LIMITED");
    if (mode === "刷新换号") page = await open("/invite", true);
    await vi.advanceTimersByTimeAsync(2000);
    page.act();
    await vi.advanceTimersByTimeAsync(0);
    page.checkSeat.value?.(false, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    const before = [api.session, api.bootstrap, api.locate, api.restore, api.session];
    if (mode === "原页同户") {
      expect(paths()).toEqual([...before, api.bootstrap, api.restore]);
      page.checkSeat.value?.(true, vi.fn());
      expect(page.phase.value).toBe("ready");
    } else {
      expect(paths()).toEqual(before);
      expect(page.phase.value).toBe("ROOM_UNAVAILABLE");
    }
  },
);

it("原席冲突返回后只核验本人，旧连接的空席不能触发入席或再次连接", async () => {
  const { request, open, paths } = browser();
  request.mockResolvedValueOnce(seat()).mockResolvedValueOnce(success());
  const page = await open(invite, true);
  const first = page.checkSeat.value;
  expect(first).toBeDefined();
  page.recheck();
  await vi.advanceTimersByTimeAsync(0);
  first?.(false, vi.fn());
  expect(paths()).toEqual([api.session, api.session]);
  expect(page.checkSeat.value).toBeUndefined();
  expect(page.enterClub.value).toBe(false);
  expect(page.phase.value).toBe("ready");
});

it("打开已到期的等待页立即清除记录，未到期刷新仍等原截止", async () => {
  const { request, open, storage, paths } = browser();
  storage.set(waitKey, String(Date.now() + 1000));
  vi.advanceTimersByTime(999);
  expect((await open()).countdown.value).toBe(1);
  expect(paths()).toEqual([]);
  vi.advanceTimersByTime(1);
  request.mockResolvedValueOnce(success());
  const legacy = await open();
  expect([legacy.phase.value, legacy.enterClub.value]).toEqual(["ready", false]);
  expect(paths()).toEqual([api.session]);
  expect(storage.has(waitKey)).toBe(false);
});

it("缓存恢复可见后，紧随的 pageshow 复用在途本人读取并保留实际限流", async () => {
  const { open, request, paths, assign } = browser();
  let reply!: (value: Response) => void;
  const foreground = new Promise<Response>((resolve) => {
    reply = resolve;
  });
  request.mockResolvedValueOnce(success()).mockReturnValueOnce(foreground);
  request.mockImplementation(() => Promise.resolve(success()));
  const page = await open();
  expect(page.phase.value).toBe("ready");
  window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
  for (const hidden of [true, false]) {
    Object.assign(document, { hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  }
  await vi.advanceTimersByTimeAsync(5);
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  await vi.advanceTimersByTimeAsync(0);
  reply(new Response(null, { status: 429, headers: { "Retry-After": "262" } }));
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.session, api.session]);
  expect(page.label.value).toBe("262 秒后重试");
  expect(page.user.value).toBeUndefined();
  await vi.advanceTimersByTimeAsync(262000);
  expect(sessionStorage.getItem(waitKey)).toBeNull();
  expect(paths()).toHaveLength(2);
  page.act();
  page.act();
  await vi.advanceTimersByTimeAsync(0);
  expect(paths()).toEqual([api.session, api.session, api.session]);
  expect(page.phase.value).toBe("ready");
  expect(assign).not.toHaveBeenCalled();
});
