import { describe, expect, it, vi } from "vitest";
import {
  authorizationUrl,
  avatar,
  decode,
  entryPath,
  parseLocator,
  retryTime,
} from "../src/gateway.js";

describe("站内入口", () => {
  it("只接受精确路径与单个不透明定位值", () => {
    const example = "A".repeat(22);
    expect(entryPath("/invite")).toBe("invite");
    for (const value of ["//invite", "/invite/", "https://example.org/", "/", "/invite?x=y"])
      expect(entryPath(value)).toBe("home");
    expect(parseLocator(`#locator=${example}`)).toBe(example);
    for (const v of [
      "",
      example.slice(1),
      "b".repeat(129),
      `${example}=`,
      `${example}&locator=${example}`,
      `${example}%21`,
    ])
      expect(parseLocator(`#locator=${v}`)).toBeNull();
  });
  it("只接受固定 Discord 授权端点", () => {
    const origin = "https://games.example.invalid";
    vi.stubGlobal("location", { origin });
    try {
      const official = "https://discord.com/oauth2/authorize";
      const callback = new URLSearchParams({
        redirect_uri: `${origin}/api/v1/auth/discord/callback`,
      });
      const withRedirect = (url: string) => url.replace(/(?=#|$)/, `?${callback}`);
      expect(authorizationUrl(withRedirect(official))).toBe(withRedirect(official));
      for (const url of [
        null,
        `${official}/test`,
        `${official}#fragment`,
        "https://discord.com.example.org/oauth2/authorize",
        "http://discord.com/oauth2/authorize",
        "https://test@discord.com/oauth2/authorize",
        "//discord.com/oauth2/authorize",
      ])
        expect(() => authorizationUrl(url && withRedirect(url))).toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("仅接受本人投影，丢弃未知字段和头像参数", () => {
    const src = "https://cdn.discordapp.com/avatars/123/abc.png";
    const input = {
      ok: true,
      version: 1,
      requestId: "test",
      returnTo: "/",
      user: { displayName: "旅人", avatarUrl: `${src}?size=80`, extra: 1 },
    };
    const result = decode(input, 200);
    expect(result.ok && result.user).toEqual({ displayName: "旅人", avatarUrl: src });
    expect(avatar("https://example.org/user.jpg")).toBeNull();
    for (const data of [{ version: 2 }, { returnTo: "//outside" }, { user: {} }, { requestId: "" }])
      expect(() => decode({ ...input, ...data }, 200)).toThrow();
    expect(() => decode(input, 403)).toThrow();
  });
  it("不转述邀请拒绝原因", () => {
    const result = decode(
      {
        ok: false,
        version: 1,
        requestId: "test",
        error: { status: 403, code: "ROOM_UNAVAILABLE", message: "内部样例" },
      },
      403,
    );
    expect(!result.ok && result.error.message).toBe("");
  });
  it("限流支持秒数、日期及无效响应头", () => {
    expect(retryTime("120.4", 100)).toBe(121100);
    expect(retryTime("0.2", 100)).toBe(1100);
    expect(retryTime(" 3600 ", 100)).toBe(3600100);
    expect(retryTime("10", 0)).toBe(10000);
    expect(retryTime("Thu, 01 Jan 1970 00:01:00 GMT", 0)).toBe(60000);
    for (const v of [null, "", "-2", "abc", "1e2", "1.5s", "Thu, 2028", "9".repeat(19)])
      expect(retryTime(v, 100)).toBe(30100);
  });
});
