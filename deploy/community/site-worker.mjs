// 独立 Worker 入口。ASSETS 须先经过此模块。准入由服务端使用同服身份组裁决。
import gateway, { site, unavailable } from "./pages/_worker.js";

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.origin !== site || url.username || url.password || url.hash) return unavailable(403);
      // 保留原回调清理、同源检查和 WebSocket 转发。入口关闭时也走原错误处理。
      if (/^\/(api|socket\.io)(\/|$)/.test(url.pathname)) return gateway.fetch(request, env);
      if (env.COMMUNITY_OPEN !== "approved" || !env.INTERNAL || !env.ASSETS) return unavailable();
      const page = url.pathname === "/" || url.pathname === "/invite";
      if (
        (!page && url.pathname !== "/THIRD_PARTY_NOTICES.txt" && !/^\/assets\/[\w-]+\.(js|css|webp|svg)$/.test(url.pathname)) ||
        url.search ||
        request.headers.has("upgrade") ||
        !["GET", "HEAD"].includes(request.method)
      ) {
        return unavailable(403);
      }
      // 浏览器保留邀请片段。静态绑定只收到无身份信息的固定页面或资源路径。
      const asset = new Request(site + (page ? "/" : url.pathname), {
        method: request.method,
        redirect: "manual",
      });
      const result = await env.ASSETS.fetch(asset);
      if (result.status !== 200) return unavailable(result.status === 404 ? 404 : 503);
      const headers = new Headers({
        "cache-control": "private, no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "x-robots-tag": "noindex, nofollow",
      });
      const type = result.headers.get("content-type");
      if (type) headers.set("content-type", type);
      return new Response(result.body, { headers });
    } catch {
      return unavailable();
    }
  },
};
