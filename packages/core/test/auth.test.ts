import { expect, it } from "vitest";
import {
  type AuthDecision,
  failure,
  parseLoginRequest,
  projectLogin,
  returnPath,
} from "../src/server.js";

const accepted = {
  ok: true,
  identity: {
    discordId: "18446744073709551615",
    displayName: "测试用户",
    avatarUrl: null,
    guildId: "100",
    roleIds: ["200"],
    policyVersion: 1,
  },
  target: "invite",
} satisfies AuthDecision;

it("仅投影本人资料与固定站内路径，不能透传身份或邀请凭据", () => {
  expect(projectLogin(accepted, "trace")).toStrictEqual({
    version: 1,
    requestId: "trace",
    ok: true,
    user: { displayName: "测试用户", avatarUrl: null },
    returnTo: "/invite",
  });
  expect(returnPath("home")).toBe("/");
  for (const input of [
    "//outside.example",
    "https://outside.example",
    "/invite?proof=x",
    "invite/..",
    "%2f",
    "invite\n",
    {},
  ]) {
    expect(returnPath(input)).toBe("/");
  }
});

it.each([
  ["CANCELLED", 400],
  ["UNAUTHORIZED", 401],
  ["ROLE_REQUIRED", 403],
  ["BANNED", 403],
  ["SESSION_EXPIRED", 401],
  ["AUTH_UNAVAILABLE", 503],
  ["RATE_LIMITED", 429],
] as const)("登录拒绝 %s 不附带外部错误", (code, status) => {
  const denied = {
    ok: false as const,
    code,
    details: "private",
    retryAfterSeconds: 1.25,
    reason: "timeout" as const,
  };
  expect(projectLogin(denied, "trace")).toEqual({
    version: 1,
    ok: false,
    requestId: "trace",
    error: { code, status, message: expect.any(String) },
  });
});

it("无访问证明只产生统一的邀请拒绝", () => {
  expect(failure("ROOM_UNAVAILABLE", "trace")).toEqual({
    version: 1,
    requestId: "trace",
    ok: false,
    error: { status: 403, code: "ROOM_UNAVAILABLE", message: "邀请不可用或无权加入" },
  });
});
it("只解析当前版本与固定目的地，拒绝夹带目标 URL 或权限字段", () => {
  expect(parseLoginRequest({ version: 1, destination: "invite" })).toEqual({
    version: 1,
    destination: "invite",
  });
  for (const value of [
    null,
    [],
    { version: 2, destination: "home" },
    { version: 1, destination: "https://outside.invalid" },
    { version: 1, destination: "invite", roleIds: ["100"] },
    { version: 1, destination: "home", invitationRef: "private" },
  ]) {
    expect(parseLoginRequest(value)).toBeNull();
  }
});
