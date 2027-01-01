<script setup lang="ts">
import { type ErrorCode, type LoginRequest, type SessionResult, version } from "@odysseia/core";
import { GameButton, GameDialog } from "@odysseia/ui";
import { ref } from "vue";
import App from "../src/App.vue";
import { type Gateway, Unavailable } from "../src/gateway.js";

const cases = [
  ["ROLE_REQUIRED", "身份组不符合", 403],
  ["BANNED", "账号封禁", 403],
  ["SESSION_EXPIRED", "会话过期", 401],
  ["AUTH_UNAVAILABLE", "服务不可用", 503],
  ["RATE_LIMITED", "限流", 429],
  ["ROOM_UNAVAILABLE", "邀请不可用", 403],
  ["CANCELLED", "取消授权", 400],
] as const;
const pending = ref<LoginRequest>();
const requestId = "local";
let finish: ((result: SessionResult) => void) | undefined;
let active = false;
function denied(code: ErrorCode, status: number): SessionResult {
  return { ok: false, version, requestId, error: { code, status, message: "" } };
}
function signedIn(invite = false): SessionResult {
  return {
    ok: true,
    version,
    requestId,
    user: { displayName: "雾港的旅人", avatarUrl: null },
    returnTo: invite ? "/invite" : "/",
  };
}
function choose(code?: ErrorCode, status = 400) {
  active = !code;
  finish?.(code ? denied(code, status) : signedIn(pending.value?.destination === "invite"));
  pending.value = undefined;
  finish = undefined;
}
const demo: Gateway = {
  async session() {
    return active ? signedIn() : denied("UNAUTHORIZED", 401);
  },
  begin(input, _locator, signal) {
    pending.value = input;
    return new Promise((resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => {
          pending.value = undefined;
          reject(new Unavailable());
        },
        { once: true },
      );
      finish = (result) => {
        window.setTimeout(() => {
          if (!signal.aborted) {
            if (!result.ok && result.error.code === "RATE_LIMITED")
              reject(new Unavailable(Date.now() + 3000));
            else resolve(result);
          }
        }, 500);
      };
    });
  },
  async logout() {
    active = false;
  },
};
</script>

<template>
  <App :gateway="demo"/>
  <span class="sample-label">本机演示 · 不连接 Discord</span>
  <GameDialog v-if="pending" title="选择隔离授权结果" @close="choose('CANCELLED')">
    <p>仅模拟当前页面的会话。刷新即清除。</p>
    <GameButton @click="choose()">允许授权</GameButton>
    <GameButton v-for="[code,name,status] of cases" :key="code" variant="quiet" @click="choose(code,status)">{{name}}</GameButton>
  </GameDialog>
</template>

<style>
.sample-label {display:block;text-align:center;color:var(--muted);font-size:.8125rem;padding:.25rem 0 .5rem;}
#app .page-shell {min-height:calc(100dvh - 2.125rem)}
</style>
