import { expect, it } from "vitest";
import { type AuthDecision, parseActivityRequest, projectLogin } from "../src/server.js";

const request = {
  version: 1,
  code: "temporary-code",
  context: { instanceId: "shared-instance", guildId: null, channelId: null },
};

it("内嵌入口允许无服务器和频道上下文，实例只是提示", () => {
  expect(parseActivityRequest(request)).toEqual(request);
  const withChannel = {
    ...request,
    context: { instanceId: "another", guildId: "9007199254740993", channelId: "42" },
  };
  expect(parseActivityRequest(withChannel)).toEqual(withChannel);
});
it("拒绝混入用户、身份组、房间、席位及令牌的请求", () => {
  for (const key of [
    "discordId",
    "userId",
    "roleIds",
    "roomId",
    "seat",
    "access_token",
    "redirect_uri",
    "target",
  ]) {
    expect(parseActivityRequest({ ...request, [key]: "client" })).toBeNull();
    expect(
      parseActivityRequest({ ...request, context: { ...request.context, [key]: "client" } }),
    ).toBeNull();
  }
  for (const invalid of [
    null,
    { ...request, version: 2 },
    { ...request, code: "" },
    { ...request, context: null },
    { ...request, context: { ...request.context, guildId: 123 } },
    { ...request, context: { ...request.context, instanceId: "" } },
  ]) {
    expect(parseActivityRequest(invalid)).toBeNull();
  }
});
it("投影只使用核验后的本人资料，排除平台上下文与适配器私有字段", () => {
  const identity = {
    discordId: "9007199254740993",
    displayName: "玩家",
    avatarUrl: null,
    guildId: "1",
    roleIds: ["2"],
    policyVersion: 1,
    context: request.context,
    code: request.code,
  };
  const result: AuthDecision = { ok: true, identity, target: "home" };
  expect(projectLogin(result, "trace")).toStrictEqual({
    ok: true,
    version: 1,
    requestId: "trace",
    user: { displayName: "玩家", avatarUrl: null },
    returnTo: "/",
  });
});
