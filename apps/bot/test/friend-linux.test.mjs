import { expect, it } from "vitest";
import { botTask } from "../friend-linux.mjs";

it("无参只启动常驻服务，未知选项和多余参数一律拒绝", () => {
  expect(botTask([])).toEqual({ service: "odysseia-bot", action: "start" });
  for (const args of [
    ["production"],
    ["--unknown"],
    ["--register", "production"],
    ["--refresh-panels", "production"],
    ["--refresh-panels", ""],
    ["--register", "--refresh-panels"],
  ])
    expect(botTask(args)).toBeUndefined();
});

it.each([
  ["--register", "register", "odysseia-bot-register-production"],
  ["--refresh-panels", "refresh", "odysseia-bot-refresh-production"],
])("%s 只调用对应的正式服维护单元", (flag, action, service) => {
  expect(botTask([flag])).toEqual({ service, action });
});
