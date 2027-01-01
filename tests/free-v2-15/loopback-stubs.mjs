// 仅供回环初始化失败用例使用，禁止访问真实浏览器与网络。
import assert from "node:assert/strict";

let current;
export function bindStub(instance) {
  current = instance;
}
export const chromium = {},
  webPaths = {};
export const request = assert.fail,
  connect = assert.fail;
export const preview = async () => current.front;
export function createServer() {
  if (current.at === "创建") throw current.error;
  return current.proxy;
}
