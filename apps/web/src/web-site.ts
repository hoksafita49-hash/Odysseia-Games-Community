import { webPaths } from "@odysseia/core";

const site = import.meta.env.ODYSSEIA_ORIGIN || "https://games.example.invalid";
// 合成浏览器只用本机地址。正式构建会消去该分支，网页参数不能调整来源。
const local = import.meta.env.ODYSSEIA_LOOPBACK === "yes";

export function acceptsWebOrigin(origin: string) {
  return local ? /^http:\/\/127\.0\.0\.1:\d+$/.test(origin) : origin === site;
}

export function acceptsCallback(url: URL) {
  const origin = globalThis.location?.origin;
  if (!origin || !acceptsWebOrigin(origin)) return false;
  const redirects = url.searchParams.getAll("redirect_uri");
  if (local)
    return (
      redirects.length === 0 ||
      (redirects.length === 1 && redirects[0] === `http://127.0.0.1:3000${webPaths.callback}`)
    );
  return redirects.length === 1 && redirects[0] === site + webPaths.callback;
}
