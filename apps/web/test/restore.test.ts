import { version, webPaths } from "@odysseia/core";
import { afterEach, expect, it, vi } from "vitest";
import { CommunityClosed, gateway } from "../src/gateway.js";
import { Invitation } from "../src/invitation.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const ok = { version, requestId: "test", ok: true } as const;
const sample = "R".repeat(43);
const key = "odysseia.web.invitation";
const locator = "x".repeat(22);
const controller = () => new AbortController().signal;
function fixture(lost = false) {
  const storage = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => storage.set(name, value),
    removeItem: (name: string) => storage.delete(name),
  });
  const requests: string[] = [];
  const result = { status: 403, code: "ROOM_UNAVAILABLE", checked: false, modern: true };
  vi.stubGlobal("fetch", async (path: string, request: RequestInit) => {
    requests.push(path);
    const headers = new Headers(request.headers);
    if (path === webPaths.bootstrap)
      return Response.json({ ...ok, csrfToken: "sample", restoreWithSession: result.modern });
    expect(headers.get("X-CSRF-Token")).toBe("sample");
    if (path === webPaths.locate && lost) throw new TypeError("模拟定位响应丢失");
    if (path === webPaths.locate) return Response.json({ ...ok, invitationRef: sample });
    if (path === webPaths.logout) return Response.json(ok);
    expect(headers.get("X-Invitation-Ref") === sample).toBe(true);
    if (result.status >= 200 && result.status < 300)
      return Response.json(ok, { status: result.status });
    if (!result.status) throw new TypeError("模拟响应丢失");
    return Response.json(
      { ...ok, ok: false, error: { status: result.status, code: result.code } },
      {
        status: result.status,
        headers: { "X-Session-Checked": result.checked ? "1" : "0", "Retry-After": "120" },
      },
    );
  });
  const verified = vi.fn(async () => ({
    ...ok,
    ok: true as const,
    user: { displayName: "旅人", avatarUrl: null },
    returnTo: "/" as const,
  }));
  const restore = (entry: Invitation) => gateway.restore?.(entry, controller(), verified);
  return { storage, requests, result, verified, restore };
}
it("关站时只提示重新检查，不消费邀请或直接发起授权", async () => {
  const { restore, verified } = fixture();
  const entry = new Invitation(locator);
  const closed = () =>
    new Response(null, { status: 503, headers: { "X-Odysseia-Community": "closed" } });
  const fetch = vi.fn(async (_path: string) => closed());
  vi.stubGlobal("fetch", fetch);
  await expect(gateway.session(controller())).rejects.toBeInstanceOf(CommunityClosed);
  await expect(restore(entry)).rejects.toBeInstanceOf(CommunityClosed);
  expect(entry.locator).toBe(locator);
  expect(verified).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.json({ ...ok, csrfToken: "sample" }));
  await expect(
    gateway.begin({ version, destination: "home" }, new Invitation(null), controller()),
  ).rejects.toBeInstanceOf(CommunityClosed);
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    webPaths.session,
    webPaths.bootstrap,
    webPaths.bootstrap,
    webPaths.begin,
  ]);
});

it("网络故障与无明确停服标记的 503 不误报停服，已送出的入座不重放", async () => {
  const { restore } = fixture();
  const fetch = vi.fn(async (_path: string) => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  await expect(gateway.session(controller())).rejects.not.toBeInstanceOf(CommunityClosed);
  fetch.mockRejectedValueOnce(new TypeError("网络不可用"));
  await expect(gateway.session(controller())).rejects.toBeInstanceOf(TypeError);
  const entry = new Invitation(null);
  entry.remember(sample, Date.now() + 30000);
  fetch.mockResolvedValueOnce(
    Response.json({ ...ok, csrfToken: "sample", restoreWithSession: true }),
  );
  fetch.mockResolvedValueOnce(
    new Response(null, { status: 503, headers: { "X-Odysseia-Community": "closed" } }),
  );
  for (const attempt of [entry, entry])
    expect(await restore(attempt)).toMatchObject({ error: { code: "ROOM_UNAVAILABLE" } });
  expect(fetch.mock.calls.filter(([path]) => path === webPaths.restore)).toHaveLength(1);
});

it("旧版仍单独核验，新版邀请只做一次合并核验，未提供定位不能创建引用", async () => {
  const { requests, result, verified, restore } = fixture();
  for (const modern of [false, true]) {
    result.modern = modern;
    expect(await restore(new Invitation(locator))).toMatchObject({
      error: { code: "ROOM_UNAVAILABLE" },
    });
    expect(requests.splice(0)).toEqual([webPaths.bootstrap, webPaths.locate, webPaths.restore]);
  }
  expect(verified).toHaveBeenCalledTimes(1);
  await restore(new Invitation(null));
  expect(requests).toEqual([]);
});
it.each([
  [503, "AUTH_UNAVAILABLE"],
  [429, "RATE_LIMITED"],
] as const)("明确未消费 %i 仅手动重用原引用且不续期", async (status, code) => {
  vi.useFakeTimers();
  const { storage, requests, result, restore } = fixture();
  const entry = new Invitation(locator);
  Object.assign(result, { status, code });
  await expect(restore(entry)).rejects.toThrow();
  const expiry = JSON.parse(storage.get(key) ?? "{}").expires;
  vi.advanceTimersByTime(121000);
  const reopened = new Invitation(null);
  expect(reopened.manual).toBe(true);
  await expect(restore(reopened)).rejects.toThrow();
  expect(JSON.parse(storage.get(key) ?? "{}").expires).toBe(expiry);
  vi.setSystemTime(expiry);
  await restore(reopened);
  expect(storage.has(key)).toBe(false);
  expect(requests.filter((x) => x === webPaths.locate)).toHaveLength(1);
  expect(requests.filter((x) => x === webPaths.restore)).toHaveLength(2);
});
it.each([
  [202, "INTERNAL"],
  [500, "INTERNAL"],
  [429, "AUTH_UNAVAILABLE"],
  [429, "INTERNAL"],
  [503, "RATE_LIMITED"],
  [503, "INTERNAL"],
  [0, "network"],
  [401, "UNAUTHORIZED"],
  [403, "ROOM_UNAVAILABLE"],
] as const)("终态或未知结果 %i %s 不再发放或重放", async (status, code) => {
  const { storage, requests, result, restore } = fixture();
  Object.assign(result, { status, code });
  const entry = new Invitation(locator);
  for (const attempt of [entry, entry, new Invitation(null)]) {
    expect(await restore(attempt)).toMatchObject({ error: { code: "ROOM_UNAVAILABLE" } });
    expect(storage.has(key)).toBe(false);
  }
  expect(requests).toEqual([webPaths.bootstrap, webPaths.locate, webPaths.restore]);
});
it("仅受检 401 可提示登录，旧操作不得清理替换后的引用", async () => {
  const { storage, result, restore } = fixture();
  Object.assign(result, { status: 401, code: "UNAUTHORIZED", checked: true });
  const entry = new Invitation(locator);
  expect(await restore(entry)).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  expect(storage.has(key)).toBe(true);
  storage.set(key, JSON.stringify({ ref: "S".repeat(43), expires: Date.now() + 2000 }));
  entry.clear();
  expect(storage.has(key)).toBe(true);
});
it("定位响应丢失不得再次兑换定位", async () => {
  const { restore, requests } = fixture(true);
  const entry = new Invitation(locator);
  for (let i = 0; i < 2; i++)
    expect(await restore(entry)).toMatchObject({ error: { code: "ROOM_UNAVAILABLE" } });
  expect(requests).toEqual([webPaths.bootstrap, webPaths.locate]);
});
it("恢复在途重开不能自动使用悬而未决的引用", () => {
  const { storage } = fixture();
  const entry = new Invitation(locator);
  entry.remember(sample, Date.now() + 1000);
  entry.mark("sent");
  expect(new Invitation(null).reference).toBeUndefined();
  expect(storage.has(key)).toBe(false);
});

it("恢复成功后只返回入座回执，清除引用且不重复恢复", async () => {
  const { restore, requests, storage, result } = fixture();
  result.status = 200;
  const entry = new Invitation(locator);
  expect(await restore(entry)).toEqual({ joined: true });
  expect(storage.has(key)).toBe(false);
  expect(await restore(entry)).toMatchObject({ error: { code: "ROOM_UNAVAILABLE" } });
  expect(requests).toEqual([webPaths.bootstrap, webPaths.locate, webPaths.restore]);
});
