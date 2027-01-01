import { expect, it } from "vitest";
import { deployment, installDeployment, parseDeployment, publicSource } from "../src/deployment.js";

const revision = "a".repeat(40);
const data = {
  origin: "https://play.example.org",
  sourceUrl: "https://code.example.org/club/repo/tree/" + revision,
  revision,
  applicationId: "10000000000000101",
  developerId: "10000000000000102",
  guildId: "10000000000000103",
  playerRoleIds: ["10000000000000104"],
  managerRoleIds: ["10000000000000105"],
};

it("独立源码地址只接收本次构建完整提交，不允许附带凭据或片段", () => {
  for (const value of [
    data.sourceUrl + "?x=y",
    data.sourceUrl + "#x",
    data.sourceUrl + "b",
    data.sourceUrl.replace("https://", "https://x@"),
    "http://example.org/" + revision,
    "https://code.example.org/main",
  ]) {
    expect(() => publicSource(data.origin, value, revision)).toThrow();
  }
  expect(() => publicSource(data.origin + "/entry", data.sourceUrl, revision)).toThrow();
  expect(() => publicSource(data.origin + ":444", data.sourceUrl, revision)).toThrow();
  expect(publicSource(data.origin, data.sourceUrl, revision).revision).toBe(revision);
});

it("空授权、额外字段、浮点编号、全员身份组与管理资格混用均不启动", () => {
  for (const change of [
    { guildId: Number(data.guildId) },
    { developerId: "" },
    { playerRoleIds: [] },
    { managerRoleIds: undefined },
    { managerRoleIds: [data.guildId] },
    { managerRoleIds: data.playerRoleIds },
    { botToken: "fixture" },
  ])
    expect(() => parseDeployment({ ...data, ...change })).toThrow();
  expect(parseDeployment({ ...data, managerRoleIds: [] }).managerRoleIds).toEqual([]);
  expect(deployment()).toBeUndefined();
  expect(() => installDeployment("not-json")).toThrow();
  expect(installDeployment(JSON.stringify(data))).toEqual(data);
  expect(Object.isFrozen(deployment()?.playerRoleIds)).toBe(true);
  expect(() => installDeployment(JSON.stringify(data))).toThrow();
});
