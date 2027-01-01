// 无账号连通验证。只向受测服务绑定发固定请求，无公网路由、凭据、页面或游戏操作。
const site = "https://games.example.invalid";
const socketPath = "/socket.io/?EIO=4&transport=websocket";
const denial = '{"ok":false,"error":{"code":"UNAUTHORIZED"}}';
const packet = (name) => '451-["' + name + '",{"_placeholder":true,"num":0}]';

function check(ok) {
  if (!ok) throw Error("无账号连通验证未通过");
}

export async function checkLink(pages) {
  const session = await pages.fetch(site + "/api/v1/session", {
    headers: { Origin: site },
    redirect: "manual",
  });
  check(
    session.status === 401 &&
      session.headers.get("cache-control") === "no-store" &&
      !session.headers.has("set-cookie") &&
      (await session.text()) === denial,
  );
  const socket = await pages.fetch(site + socketPath, {
    headers: { Origin: site, Upgrade: "websocket" },
    redirect: "manual",
  });
  const ws = socket.webSocket;
  check(socket.status === 101 && ws && !socket.headers.has("set-cookie"));
  await new Promise((resolve, reject) => {
    let step = 0;
    const timeout = setTimeout(failed, 35000);
    function failed() {
      clearTimeout(timeout);
      reject(Error("无账号通道未按约定关闭"));
      if (ws.readyState === 1) ws.close(1000);
    }
    ws.binaryType = "arraybuffer";
    ws.addEventListener("error", failed);
    ws.addEventListener("close", ({ code }) => {
      if (step !== 5 || ![1000, 1005].includes(code)) return failed();
      clearTimeout(timeout);
      resolve();
    });
    ws.addEventListener("message", ({ data }) => {
      try {
        if (step !== 3) check(typeof data === "string" && data.length <= 4096);
        switch (step++) {
          case 0: {
            check(data.startsWith("0{"));
            const info = JSON.parse(data.slice(1));
            check(info.sid && info.pingInterval === 25000 && info.pingTimeout === 20000);
            ws.send("40");
            break;
          }
          case 1:
            check(data.startsWith("40{") && JSON.parse(data.slice(2)).sid);
            ws.send(packet("up"));
            ws.send(Uint8Array.of(0, 255, 128, 13, 10, 1).buffer);
            break;
          case 2:
            check(data === packet("down"));
            break;
          case 3:
            check(
              data instanceof ArrayBuffer &&
                data.byteLength === 6 &&
                new Uint8Array(data).join(",") === "1,10,13,128,255,0",
            );
            break;
          case 4:
            check(data === "2");
            ws.send("3");
            ws.send("41");
            ws.close(1000);
            break;
          default:
            failed();
        }
      } catch {
        failed();
      }
    });
    ws.accept();
  });
}

export default {
  async test(_ctx, env) {
    check(env.CASE === "link");
    await checkLink(env.PAGES);
    return true;
  },
};
