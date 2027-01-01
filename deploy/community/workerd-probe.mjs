// workerd test 没有入站监听。先经两层服务绑定完成真实升级，再接回等待中的本机客户端。
export default {
  async test(_ctrl, env) {
    const game = await env.PAGES.fetch(env.SITE + env.PATH, {
      headers: { Origin: env.SITE, Upgrade: env.UPGRADE, "X-Local-Discard": env.DISCARD },
    });
    if (game.status !== 101 || !game.webSocket) throw Error("两层服务未升级");
    const link = await env.LINK.fetch("http://127.0.0.1/__pair", {
      headers: { Upgrade: "websocket" },
    });
    if (link.status !== 101 || !link.webSocket) throw Error("本机客户端未配对");
    const a = game.webSocket;
    const b = link.webSocket;
    await new Promise((resolve, reject) => {
      let closing = false;
      let binaryUp = 0;
      let binaryDown = 0;
      let ping = 0;
      let pong = 0;
      const timer = setTimeout(fail, 35000);
      function fail() {
        clearTimeout(timer);
        reject(Error("回环帧或关停异常"));
      }
      function bind(from, to) {
        from.binaryType = "arraybuffer";
        from.addEventListener("error", fail);
        from.addEventListener("message", ({ data }) => {
          try {
            if (data instanceof ArrayBuffer) {
              if (data.byteLength !== 6) return fail();
              if (from === a) binaryDown++;
              else binaryUp++;
            } else if (typeof data !== "string" || data.length > 4096) return fail();
            else if (from === a && data === "2") ping++;
            else if (from === b && data === "3") pong++;
            to.send(data);
          } catch {
            fail();
          }
        });
        from.addEventListener("close", ({ code }) => {
          if (code !== 1000 && code !== 1005) return fail();
          if (!closing) {
            if (from !== b) return fail();
            closing = true;
            to.close(1000);
          } else {
            if (binaryUp !== 1 || binaryDown !== 1 || ping !== 1 || pong !== 1) return fail();
            clearTimeout(timer);
            resolve();
          }
        });
        from.accept();
      }
      bind(b, a);
      bind(a, b);
    });
    return true;
  },
};
