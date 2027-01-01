// 仅允许正式站的内部服务绑定调用。GAME 必须是单个 VPC Service，禁用公开入口。
import { accepted, unavailable } from "./pages/_worker.js";

export default {
  async fetch(request, env) {
    try {
      if (!accepted(request)) return unavailable(403);
      if (!env.GAME) return unavailable();
      const url = new URL(request.url);
      const target = "http://127.0.0.1:3061" + url.pathname + url.search;
      const upstream = new Request(target, {
        method: request.method,
        headers: request.headers,
        redirect: "manual",
        body: request.body ? await request.arrayBuffer() : undefined,
      });
      return await env.GAME.fetch(upstream);
    } catch {
      return unavailable();
    }
  },
};
