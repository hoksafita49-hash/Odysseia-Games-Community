import { channel } from "node:diagnostics_channel";
import { isDeepStrictEqual } from "node:util";
import { failure, projectLogin, type SessionReply } from "@odysseia/core/server";
import { beforeEach, expect, it, vi } from "vitest";
import { config, harness, random, recheck } from "./fixture.js";

const token = "/oauth2/token";
const profile = "/users/@me";
const member = "/guilds/111/member";
const faults = ["响应前超时", "读取正文超时", "读取正文中断"] as const;
type Fault = (typeof faults)[number];

beforeEach(() => {
  const logs = (["log", "debug", "info", "warn", "error"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
  return () => {
    const count = logs.reduce((n, log) => n + log.mock.calls.length, 0);
    vi.restoreAllMocks();
    expect(count, "认证流程不应记录上游输入或异常").toBe(0);
  };
});

function interrupt(h: ReturnType<typeof harness>, path: string, fault: Fault) {
  const send = h.transport.getMockImplementation();
  if (!send) throw Error("缺少隔离传输");
  // 另一服只持有首服的准入组，不能替代本次未确认的资格。
  h.upstream.members.set("222", ["12"]);
  h.transport.mockClear();
  const timers = new Map<AbortSignal, AbortController>();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const control = new AbortController();
    timers.set(control.signal, control);
    return control.signal;
  });
  let hits = 0;
  h.transport.mockImplementation(async (url, options) => {
    if (!url.endsWith(path)) return send(url, options);
    const signal = options.signal;
    const control = signal && timers.get(signal);
    if (!signal || !control) throw Error("请求未绑定超时信号");
    hits++;
    // 模拟携带合成授权头、换码表单和令牌的底层错误。断言失败也不打印原值。
    const detail = [
      new Headers(options.headers).get("authorization"),
      options.body,
      h.access,
      h.refresh,
    ].join(" ");
    const expire = () => control.abort(new DOMException(detail, "TimeoutError"));
    if (fault === "响应前超时") {
      expire();
      signal.throwIfAborted();
    }
    return new Response(
      new ReadableStream(
        {
          pull(body) {
            if (fault === "读取正文超时") expire();
            body.error(signal.aborted ? signal.reason : new Error(detail));
          },
        },
        { highWaterMark: 0 },
      ),
    );
  });
  return (reply: SessionReply) => {
    const reason = fault === "读取正文中断" ? "upstream" : "timeout";
    const decision = { ok: false, code: "AUTH_UNAVAILABLE", reason };
    expect(isDeepStrictEqual(reply, { decision }), "拒绝时只返回内部错误分类").toBe(true);
    expect(
      isDeepStrictEqual(projectLogin(reply.decision, "test"), failure("AUTH_UNAVAILABLE", "test")),
      "公开错误不带内部原因或凭据",
    ).toBe(true);
    expect(hits).toBe(1);
    const other = h.transport.mock.calls.filter(([url]) => url.endsWith("/guilds/222/member"));
    expect(other.length).toBe(path === member ? 1 : 0);
    expect(timeout.mock.calls.length).toBe(h.transport.mock.calls.length);
    expect(timeout.mock.calls.every(([ms]) => ms === 5000)).toBe(true);
    h.transport.mockImplementation(send);
    timeout.mockRestore();
  };
}

for (const fault of faults) {
  it.each([token, profile, member])(`登录 %s ${fault}，不签发且不能重放`, async (path) => {
    const h = harness(config);
    const { callback } = await h.browser().start(random());
    const issue = vi.spyOn(h.store, "issue");
    const check = interrupt(h, path, fault);
    const finish = () => h.auth.finish({ ...callback, cookie: undefined, requestId: "test" });
    check(await finish());
    expect(h.transport.mock.calls.filter(([url]) => url.endsWith(token)).length).toBe(1);
    expect(h.pending.size).toBe(0);
    h.transport.mockClear();
    expect(
      isDeepStrictEqual(await finish(), { decision: { ok: false, code: "UNAUTHORIZED" } }),
    ).toBe(true);
    expect(h.transport.mock.calls.length).toBe(0);
    expect(issue.mock.calls.length).toBe(0);
    expect(h.accounts.size + h.sessions.size).toBe(0);
  });

  it.each([profile, member])(`续期与邀请 %s ${fault}，拒绝新增准入并允许重查`, async (path) => {
    const h = harness(recheck);
    const page = h.browser();
    expect((await (await page.start(random())).finish()).ok).toBe(true);
    h.clock.ms += 16 * 60_000;
    const input = page.input();
    const proof = vi.fn(async () => true);
    const rotate = vi.spyOn(h.store, "rotate");
    const check = interrupt(h, path, fault);
    const [reply, invite] = await Promise.all([h.auth.inspect(input), h.auth.invite(input, proof)]);
    check(reply);
    expect(isDeepStrictEqual(invite, failure("ROOM_UNAVAILABLE", "test"))).toBe(true);
    expect(proof.mock.calls.length).toBe(0);
    expect(rotate.mock.calls.length).toBe(0);
    const next = await h.auth.inspect(input);
    if (!next.decision.ok || next.cookie?.kind !== "set") throw Error("恢复后未通过续期");
    expect(rotate.mock.calls.length).toBe(1);
    expect((await h.auth.session(input)).ok).toBe(false);
    expect((await h.auth.invite(page.input(next.cookie.value), proof)).ok).toBe(true);
    expect(proof.mock.calls.length).toBe(1);
  });
}

it("回调故障仅报告固定阶段与类别，不携带上游内容或凭据", async () => {
  const diagnostics = channel("odysseia.oauth.failure");
  const events: unknown[] = [];
  const receive = (event: unknown) => events.push(event);
  diagnostics.subscribe(receive);
  try {
    const h = harness(config);
    const b = h.browser();
    const first = await b.start(random());
    h.transport.mockResolvedValueOnce(
      Response.json({ error: "invalid_client", error_description: h.access }, { status: 400 }),
    );
    expect(await first.finish()).toMatchObject({ ok: false, code: "AUTH_UNAVAILABLE" });
    const next = await b.start(random());
    vi.spyOn(h.store, "issue").mockRejectedValueOnce(new Error(h.access));
    expect(await next.finish()).toMatchObject({ ok: false, code: "AUTH_UNAVAILABLE" });
    expect((await (await b.start(random())).finish()).ok).toBe(true);
    expect(isDeepStrictEqual(events, ["TOKEN_CLIENT", "ISSUE_INTERNAL"])).toBe(true);
  } finally {
    diagnostics.unsubscribe(receive);
  }
});
