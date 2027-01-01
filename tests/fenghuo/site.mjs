// 仅在本机使用合成会话。没有选人接口或外部 OAuth 配置。
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { extname } from "node:path";

const { sevenFixture } = await import(
  new URL("../../apps/server/test/fenghuo-host.mjs", import.meta.url).href
);

export { sevenFixture };

export const origin = "http://127.0.0.1:5173";
const dist = new URL("../../apps/web/.cache/seven-client/dist/", import.meta.url);
const mime = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
};
export async function localTable({ solo = false } = {}) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.ODYSSEIA_FENGHUO_QA, "temporary");
  const index = await readFile(new URL("index.html", dist));
  const assets = new Set(await readdir(new URL("assets/", dist)));
  const { prepareLocalSeven, cleanup } = await sevenFixture();
  const { app, qa, host } = await prepareLocalSeven({
    postgresPassword: "a".repeat(48),
    redisPassword: "b".repeat(48),
  });
  const close = async () => {
    try {
      await app.close();
    } finally {
      cleanup();
    }
  };
  let login;
  try {
    assert.equal(host, "127.0.0.1");
    app.addHook("onRequest", async (req, res) => {
      if (
        (req.headers.host !== undefined &&
          req.headers.host !== "localhost:80" &&
          req.headers.host !== "127.0.0.1:5173") ||
        (req.headers.origin && req.headers.origin !== origin)
      )
        return res.code(403).send();
    });
    app.get("/assets/:name", async (req, res) => {
      const { name } = req.params;
      const type = mime[extname(name)];
      if (!type || !assets.has(name)) return res.code(404).send();
      return res.type(type).send(await readFile(new URL("assets/" + name, dist)));
    });
    app.get("/", async (req, res) => {
      if (solo && login && req.cookies?.od_session !== login.cookies.od_session)
        for (const [key, val] of Object.entries(login.cookies)) {
          res.setCookie(key, val, { path: "/", sameSite: "strict", httpOnly: true });
        }
      return res.type("text/html; charset=utf-8").send(index);
    });
    await app.ready();
    if (solo) login = await qa.login(0);
    assert.equal(await app.listen({ host, port: 5173 }), origin);
    return { qa, close };
  } catch (e) {
    await close();
    throw e;
  }
}
