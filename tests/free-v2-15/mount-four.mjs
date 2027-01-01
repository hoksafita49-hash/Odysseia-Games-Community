import { assembleFour, assembleSix } from "@odysseia/server/four/runtime";

// 由隔离装配者在同进程调用。四份模块按服务端安装表绑定，客户端不能提供入口或规则。
export async function mountFour({
  buildServer,
  config,
  services,
  bridge,
  installed,
  freePlan,
  loadFreeEngine,
  six = false,
}) {
  if (
    config?.mode !== "test" ||
    config.oauth?.mode !== "isolated" ||
    bridge?.kind !== "fixture" ||
    config.host !== "127.0.0.1" ||
    !services.rooms ||
    !services.auth
  )
    throw Error("仅接受本机隔离测试装配");
  const assemble = six ? assembleSix : assembleFour;
  const { factory, offers } = await assemble({ installed, freePlan, loadFreeEngine });
  const app = buildServer(
    config,
    six ? { ...services, catalog: "six" } : services,
    bridge,
    undefined,
    undefined,
    factory,
  );
  return { app, offers };
}
