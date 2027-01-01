// 仅供隔离开服脚本调用。放在 tests 下，沿用 tests/phase1 和 tests/y03 的回环入口。
// 玩法由本机装配者选择，不接受客户端传入的席数、规则版本、结算或计时参数。
const presets = new Map([
  ["x1", [2, "X1", { clock: "standard" }]],
  ["d1", [3, "D1-R0.3", { clock: "standard", mode: "free" }]],
  ["m1", [4, "M1-R0.3", { timing: "standard", mode: "free" }]],
  ["m2", [4, "M2-R0.3", { timing: "standard", mode: "free" }]],
]);

// 对齐 tests/y03/players.mjs 的合成上游。下标仅标识独立测试端，不作为可信座号。
export function freePlan(game) {
  if (!presets.has(game)) throw Error("未知隔离玩法");
  const [count, ruleVersion, options] = presets.get(game);
  const identities = Array.from("甲乙丙丁".slice(0, count), (name, i) =>
    Object.freeze({ id: String(8200000000000100 + i), username: "测试玩家" + name }),
  );
  return Object.freeze({
    game,
    count,
    ruleVersion,
    identities: Object.freeze(identities),
    input(gameId) {
      if (typeof gameId !== "string" || !gameId.trim()) throw Error("缺少服务端对局编号");
      return Object.freeze({ gameId, ruleVersion, ...options });
    },
  });
}

export async function loadFreeEngine(game) {
  switch (game) {
    case "x1":
      return (await import("@odysseia/xiangqi")).xiangqi;
    case "d1":
      return (await import("@odysseia/doudizhu")).doudizhuEngine;
    case "m1":
      return (await import("@odysseia/mahjong")).standardEngine;
    case "m2":
      return (await import("@odysseia/mahjong")).sichuanEngine;
    default:
      throw Error("未知隔离玩法");
  }
}

// 与 Y03 共用隔离测试前提。只接受既有测试配置和 fixture，不读取环境或连接存储。
function checkFixture(config, bridge) {
  const host = "127.0.0.1";
  const inRange = (n, lo, hi) => Number.isInteger(n) && n >= lo && n < hi;
  if (
    config?.mode !== "test" ||
    config.host !== host ||
    config.port !== 3000 ||
    config.origin !== "http://127.0.0.1:5173" ||
    config.oauth?.mode !== "isolated" ||
    config.oauth.redirectUri !== "http://127.0.0.1:3000/api/v1/auth/discord/callback" ||
    config.createAdapter !== undefined ||
    bridge?.kind !== "fixture" ||
    config.database?.host !== host ||
    config.database.database !== "odysseia_test" ||
    !inRange(config.database.port, 31000, 39000) ||
    config.redis?.host !== host ||
    !inRange(config.redis.port, 39000, 47000)
  )
    throw Error("需要本机隔离测试配置和合成上游");
}

// mount 由多玩法房间适配方提供。必须先返回未监听的 app 和它实际支持的玩法、版本、席数。
// 不给 Y 的 buildServer 偷换第五参。复用已完成隔离项目核验、迁移和注册的宿主。
export async function withFreeRoom({ game, config, bridge, mount, loopback, roomUpgrade }, run) {
  checkFixture(config, bridge);
  const plan = freePlan(game);
  if (![mount, loopback, roomUpgrade, run].every((f) => typeof f === "function"))
    throw Error("隔离入口未装配");
  const engine = await loadFreeEngine(game);
  if (typeof engine?.init !== "function") throw Error("引擎未安装");
  checkFixture(config, bridge);
  const room = await mount(plan, engine);
  const app = room?.app;
  let front;
  try {
    if (
      room?.game !== game ||
      room.count !== plan.count ||
      room.ruleVersion !== plan.ruleVersion ||
      !app?.server ||
      app.server.listening !== false ||
      typeof app.close !== "function"
    )
      throw Error("房间能力不匹配，拒绝监听");
    checkFixture(config, bridge);
    front = await loopback(app, undefined, roomUpgrade);
    const url = new URL(front.target);
    if (
      url.origin !== front.target ||
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      ["3000", "5173", "55521", "56521", "55531", "56531"].includes(url.port)
    )
      throw Error("隔离服务地址不符");
    return await run(front, plan);
  } finally {
    try {
      await front?.close();
    } finally {
      await app?.close();
    }
  }
}
