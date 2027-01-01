import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const issuer = "https://discord.com";
export const authorized = (state, code) => ({ state, code, iss: issuer });
export const cancelled = ({ state, iss }) => ({ state, error: "access_denied", iss });

// 仅供正常浏览器路径。异常样本从合法查询开始，每次只改变一个条件。
export function callbackParams(input) {
  const params = new URLSearchParams(input);
  assert.ok(params.getAll("iss").length === 1 && params.get("iss") === issuer);
  return params;
}

async function snapshot(db, state) {
  const hash = createHash("sha256").update(state).digest("hex");
  const { rows } = await db.query(
    `SELECT (SELECT count(*)::int FROM account) AS accounts,
            (SELECT count(*)::int FROM web_session) AS sessions,
            EXISTS(SELECT 1 FROM oauth_transaction WHERE state_hash=$1) AS pending`,
    [hash],
  );
  return rows[0];
}

export async function verifyIssuers({
  db,
  bootstrap,
  begin,
  finish,
  read,
  counters,
  parseCallback,
}) {
  const failures = [];
  // 先验证非法输入，再走成功登录。每一行有独立预会话和真实的一次性事务。
  for (const cancel of [true, false]) {
    const cases = [
      ["缺失", (p) => p.delete("iss")],
      ["错误", (p) => p.set("iss", "https://discord.com/")],
      ["异域", (p) => p.set("iss", "https://outside.invalid")],
      ["重复", (p) => p.append("iss", issuer)],
      ["二次编码", (p) => p.set("iss", encodeURIComponent(issuer))],
      ["未知字段", (p) => p.set("extra", "test")],
      ["结果混用", (p) => p.set(cancel ? "code" : "error", cancel ? "sample" : "access_denied")],
      ["正确", () => {}, true],
    ];
    if (cancel) cases.push(["附描述", (p) => p.set("error_description", "user cancelled"), true]);
    for (const [name, change, valid = false] of cases) {
      const client = await bootstrap();
      const attempt = await begin(client);
      const query = callbackParams(cancel ? cancelled(attempt) : attempt);
      change(query);
      const pre = client.cookies.od_pre.split(".")[0];
      const parsed = parseCallback(new URLSearchParams(query.toString()), pre);
      const before = await snapshot(db, attempt.state);
      assert.ok(before.pending);
      const start = counters();
      const result = await finish(client, query);
      const after = await snapshot(db, attempt.state);
      const end = counters();
      const status = await read(client, result.session);
      const expectLogin = valid && !cancel;
      const accepted = parsed !== null;
      const handler = end.finishes - start.finishes;
      const exchange = end.exchanges - start.exchanges;
      const sessions = after.sessions - before.sessions;
      const accounts = after.accounts - before.accounts;
      const notice = valid ? (cancel ? "CANCELLED" : undefined) : "UNAUTHORIZED";
      const ok =
        accepted === valid &&
        (!valid ||
          (parsed.state === attempt.state &&
            parsed.preSession === pre &&
            (cancel ? parsed.result.cancelled === true : parsed.result.code === attempt.code))) &&
        handler === Number(valid) &&
        exchange === Number(expectLogin) &&
        !after.pending === valid &&
        sessions === Number(expectLogin) &&
        accounts === Number(expectLogin) &&
        Boolean(result.session) === expectLogin &&
        (result.notice || undefined) === notice &&
        status === (expectLogin ? 200 : 401);
      const label = (cancel ? "取消" : "授权") + name;
      console.log(
        "I8",
        label,
        "解析/处理/换码",
        Number(accepted),
        handler,
        exchange,
        "消费/新会话/新户",
        Number(!after.pending),
        sessions,
        accounts,
        "本人",
        status,
        ok ? "通过" : "失败",
      );
      if (!ok) failures.push(label);
      if (cancel && valid) {
        const replay = await finish(client, attempt);
        const current = counters();
        if (
          replay.session ||
          replay.notice !== "UNAUTHORIZED" ||
          current.finishes !== end.finishes + 1 ||
          current.exchanges !== end.exchanges ||
          (await read(client, replay.session)) !== 401
        )
          failures.push(`${label}重放`);
      }
    }
  }
  assert.deepEqual(failures, [], "I8 回调契约不符");
  console.log("I8 17 项回调及两次取消后重放通过");
}
