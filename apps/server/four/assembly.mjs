import { launchPort } from "./launch-port.mjs";
import { launchCollection } from "./launch-rooms.mjs";

const entries = [
  ["d1", "doudizhuEngine", "D1-R0.3"],
  ["x1", "xiangqi", "X1"],
  ["m1", "standardEngine", "M1-R0.3"],
  ["m2", "sichuanEngine", "M2-R0.3"],
];

// 隔离装配与固定入口共用引擎、版本、投影、人数及回执校验。
async function loadRoutes({ installed, freePlan, loadFreeEngine }) {
  const routes = [];
  for (const [game, key, version] of entries) {
    const plan = freePlan(game);
    const api = installed[game];
    const engine = await loadFreeEngine(game);
    if (
      !engine ||
      engine !== api?.[key] ||
      plan.game !== game ||
      plan.ruleVersion !== version ||
      ![
        "init",
        "snapshot",
        "restore",
        "project",
        "timer",
        "finish",
        "timeout",
        "leave",
        "reduce",
      ].every((name) => typeof engine[name] === "function")
    )
      throw Error("免费房引擎或版本不匹配");
    const adapter =
      game === "d1"
        ? api.doudizhuFreeRoom
        : game === "m1"
          ? api.m1Free
          : game === "m2"
            ? api.sichuanFreeRoom
            : null;
    if (
      game === "x1"
        ? typeof api.projectXiangqiFrame !== "function" ||
          typeof api.reduceXiangqiAct !== "function"
        : !["init", "restore", "project", game === "m2" ? "act" : "reduce"].every(
            (name) => typeof adapter?.[name] === "function",
          )
    )
      throw Error("免费房适配器未安装");
    routes.push({ plan, port: launchPort(plan, api) });
  }
  return routes;
}

export async function assembleFour(options) {
  return assemble(await loadRoutes(options));
}

// 只从六款入口加载两个正式适配器。未扩容的四桌包不依赖派对引擎或额外迁移。
export async function assembleSix(options) {
  const routes = await loadRoutes(options);
  const { partyRoutes } = await import("./party.mjs");
  return assemble([...routes, ...partyRoutes()]);
}

// 仅隔离七款入口装入新引擎。四款与六款的产物不需要携带新包或新适配器。
export async function assembleSeven(options) {
  const routes = await loadRoutes(options);
  const { partyRoutes } = await import("./party.mjs");
  const { fenghuoPort } = await import("./fenghuo-port.mjs");
  const api = await import("@odysseia/fenghuo-sanguo");
  return assemble([
    ...routes,
    ...partyRoutes(),
    { plan: { game: "fh5", count: 5 }, port: fenghuoPort(api, 5) },
    { plan: { game: "fh8", count: 8 }, port: fenghuoPort(api, 8) },
  ]);
}

function assemble(routes) {
  const create = launchCollection(routes);
  const offers = Object.freeze(
    routes.map(({ plan }) =>
      Object.freeze({
        game: plan.game,
        mode: "free",
        preset: "standard",
        label: "标准",
      }),
    ),
  );
  const launch = Object.freeze(offers.slice(0, entries.length));
  const six = Object.freeze(offers.slice(0, entries.length + 2));
  const factory = (...args) => {
    const runtime = create(...args);
    const command = runtime.command.bind(runtime);
    runtime.command = async (player, input, current) => {
      const sync = input?.type === "sync";
      const reply = await command(player, input, current);
      // 保留未刷新的首发客户端。只裁本次目录，开桌和入席仍按服务端装配、身份和区域判断。
      if (!sync || !reply.ok) return reply;
      return { ...reply, offers: current.launchOnly ? launch : current.sixOnly ? six : offers };
    };
    return runtime;
  };
  return { factory, offers };
}
