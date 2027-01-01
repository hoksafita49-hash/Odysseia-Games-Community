import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { basename, resolve } from "node:path";
import { webPaths } from "@odysseia/core";
import { chromium } from "@playwright/test";
import { preview } from "vite";

export const site = "http://127.0.0.1:5173";
export const api = "http://127.0.0.1:3000";

// 只在浏览器地址中保留约定端口。两个监听均由内核分配，正式 Web 预览仅供本次代理访问。
export async function loopback(app, observe, upgrade, webRoot = "apps/web") {
  // 六款合成浏览器固定读取 NODE_ENV=test pnpm build:six-web 的独立输出。
  if (basename(webRoot) === "six-client" || basename(webRoot) === "six-qa-client") {
    assert.equal(process.env.NODE_ENV, "test", "六款回环验收仅在测试进程运行");
    webRoot = resolve(webRoot, "..", "six-qa-client");
  }
  const target = await app.listen({ host: "127.0.0.1", port: 0 });
  const port = Number(new URL(target).port);
  assert.ok(port && ![3000, 5173, 55521, 56521].includes(port));
  // 交付前由当前作用域逆序回收，成功后才把本次资源移交给 close。应用由外层负责。
  await using pending = new AsyncDisposableStack();
  const front = await preview({
    configFile: false,
    root: webRoot,
    envDir: false,
    logLevel: "silent",
    preview: { host: "127.0.0.1", port: 0, strictPort: true },
  });
  pending.defer(() => front.close());
  const webPort = front.httpServer.address().port;
  const paths = new Set(Object.values(webPaths));
  paths.delete(webPaths.callback);
  const proxy = createServer((req, res) => {
    if (!URL.canParse(req.url)) return res.writeHead(400).end();
    const url = new URL(req.url);
    if (url.origin === server && url.pathname === "/probe")
      return res.writeHead(200, { "Content-Type": "text/plain" }).end();
    req.url = url.pathname + url.search;
    const web = url.origin === site;
    if (web && req.url.startsWith("/api") && !paths.has(req.url)) return res.writeHead(404).end();
    if (!web && url.origin !== api && url.origin !== target) return res.writeHead(403).end();
    observe?.(req.url);
    const forward = request(
      {
        host: "127.0.0.1",
        port: web && !paths.has(req.url) ? webPort : port,
        method: req.method,
        path: req.url,
        headers: req.headers,
      },
      (up) => {
        res.writeHead(up.statusCode, up.headers);
        up.on("aborted", () => res.destroy());
        up.pipe(res);
      },
    );
    forward.on("error", () => res.destroy());
    req.pipe(forward);
  });
  pending.defer(() => proxy.closeAllConnections());
  pending.defer(() => proxy.close());
  // Playwright 的 APIRequestContext 对 HTTP 也使用 CONNECT，只允许本进程后端。
  const tunnel = upgrade?.(proxy, port, site);
  proxy.on("connect", (req, socket, head) => {
    if (req.url !== new URL(target).host)
      return tunnel ? tunnel(req, socket, head) : socket.destroy();
    const upstream = connect(port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const server = `http://127.0.0.1:${proxy.address().port}`;
  const owned = pending.move();
  return {
    target,
    async launch(channel, mode) {
      const desk = [
        "x1-local",
        "d1-local",
        "m1-local",
        "m2-local",
        "fuse-local",
        "fog-local",
      ].includes(mode);
      assert(mode === undefined || (desk && !channel && process.env.NODE_ENV === "test"));
      const browser = await chromium.launch({
        // Windows 可见试桌复用本机已安装的 Chrome，仍由 Playwright 建立临时配置。
        channel: desk && process.platform === "win32" ? "chrome" : channel,
        proxy: { server },
        ...(desk
          ? { headless: false, chromiumSandbox: true, handleSIGINT: false, handleSIGTERM: false }
          : {}),
        args: [
          "--proxy-bypass-list=<-loopback>",
          ...(desk
            ? [
                "--disable-background-networking",
                "--disable-quic",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
              ]
            : []),
        ],
      });
      try {
        // 探针只访问代理自己的随机端口。只有代理收到绝对 URL 才返回 200。
        const page = await browser.newPage();
        assert.equal((await page.goto(`${server}/probe`)).status(), 200);
        await page.close();
        return browser;
      } catch (error) {
        await browser.close();
        throw error;
      }
    },
    close: () => owned.disposeAsync(),
  };
}
