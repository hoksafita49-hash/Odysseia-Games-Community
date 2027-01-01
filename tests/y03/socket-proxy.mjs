import { createServer, request } from "node:http";

// Chromium 经 HTTP 代理对 ws 使用 CONNECT。只把本站的 Socket.IO 升级发到本进程后端。
// 不监听逻辑站点端口，不转发普通 HTTP 或任意目标的 CONNECT。
export function roomUpgrade(proxy, port, site) {
  const tunnel = createServer((_req, res) => res.writeHead(403).end());
  const host = new URL(site).host;
  const upgrade = (req, socket, head) => {
    const url = URL.parse(req.url, site);
    if (
      !url ||
      ![site, site.replace("http:", "ws:")].includes(url.origin) ||
      url.pathname !== "/socket.io/" ||
      req.method !== "GET" ||
      req.headers.host !== host ||
      req.headers.origin !== site ||
      req.headers.upgrade?.toLowerCase() !== "websocket"
    )
      return socket.destroy();
    const forward = request({
      host: "127.0.0.1",
      port,
      path: url.pathname + url.search,
      headers: req.headers,
    });
    socket.on("close", () => forward.destroy());
    socket.on("error", () => forward.destroy());
    forward.on("error", () => socket.destroy());
    forward.on("response", (res) => {
      res.destroy();
      socket.destroy();
    });
    forward.on("upgrade", (res, upstream, rest) => {
      const headers = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2)
        headers.push(`${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}`);
      socket.write(["HTTP/1.1 101 Switching Protocols", ...headers, "", ""].join("\r\n"));
      if (rest.length) socket.write(rest);
      if (head.length) upstream.write(head);
      upstream.on("error", () => socket.destroy());
      upstream.on("close", () => socket.destroy());
      socket.on("close", () => upstream.destroy());
      socket.pipe(upstream).pipe(socket);
    });
    forward.end();
  };
  tunnel.on("upgrade", upgrade);
  proxy.on("upgrade", upgrade);
  return (req, socket, head) => {
    if (req.url !== host) return socket.destroy();
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    tunnel.emit("connection", socket);
    if (head.length) socket.unshift(head);
  };
}
