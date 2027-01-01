import { launchPort } from "./launch-port.mjs";
import { launchRooms } from "./launch-rooms.mjs";

// 供 withFreeRoom 使用。外层提供同一份已核验的本机测试配置及专属空库。
export function freeMount({ buildServer, config, services, bridge, installed }) {
  return async (plan, engine) => {
    const key = { x1: "xiangqi", d1: "doudizhuEngine", m1: "standardEngine", m2: "sichuanEngine" }[
      plan.game
    ];
    if (
      !key ||
      !engine ||
      engine !== installed[key] ||
      !services.rooms ||
      config.mode !== "test" ||
      config.oauth.mode !== "isolated" ||
      bridge.kind !== "fixture"
    )
      throw Error("本机免费房装配不一致");
    const factory = launchRooms(plan, launchPort(plan, installed));
    const app = buildServer(config, services, bridge, undefined, undefined, factory);
    return { app, game: plan.game, count: plan.count, ruleVersion: plan.ruleVersion };
  };
}
