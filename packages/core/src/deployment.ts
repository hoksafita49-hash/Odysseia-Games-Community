/**
 * 唯一部署单元。外部 HTTP/Discord 消息、命令行参数和网页查询串不参与配置。
 * 由受保护的启动器在导入应用模块之前安装。没有配置时业务入口拒绝服务。
 */
export type Source = Readonly<{ origin: string; sourceUrl: string; revision: string }>;
export type Deployment = Source &
  Readonly<{
    applicationId: string;
    guildId: string;
    developerId: string;
    playerRoleIds: readonly string[];
    managerRoleIds: readonly string[];
  }>;

function need(condition: unknown): asserts condition {
  if (!condition) throw Error("部署参数不完整或格式错误，请核对站点、源码版本及授权配置");
}
function https(value: unknown): URL {
  need(typeof value === "string" && value.length <= 360);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw Error("部署地址格式错误");
  }
  need(url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash);
  need(/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z0-9-]+$/.test(url.hostname));
  return url;
}

// 这三个字段会出现在网页中。只接受固定版本的公开地址，不接受带令牌的查询串。
export function publicSource(origin: unknown, sourceUrl: unknown, revision: unknown): Source {
  const site = https(origin);
  const source = https(sourceUrl);
  need(typeof origin === "string" && site.origin === origin && !site.port);
  need(typeof revision === "string" && /^[0-9a-f]{40}$/.test(revision) && !/^0+$/.test(revision));
  need(
    typeof sourceUrl === "string" &&
      source.href === sourceUrl &&
      /^\/[A-Za-z0-9_./~-]+$/.test(source.pathname) &&
      source.pathname
        .split("/")
        .some(
          (part) =>
            part === revision || part === revision + ".tar.gz" || part === revision + ".zip",
        ),
  );
  return Object.freeze({ origin, sourceUrl, revision });
}

function snowflake(id: unknown): id is string {
  return (
    typeof id === "string" && /^[1-9]\d{16,19}$/.test(id) && BigInt(id) <= 18446744073709551615n
  );
}
export function parseDeployment(value: unknown): Deployment {
  need(value && typeof value === "object" && !Array.isArray(value));
  const data = value as Record<string, unknown>;
  const fields = [
    "origin",
    "sourceUrl",
    "revision",
    "applicationId",
    "guildId",
    "developerId",
    "playerRoleIds",
    "managerRoleIds",
  ];
  need(
    Reflect.ownKeys(data).length === fields.length && fields.every((k) => Object.hasOwn(data, k)),
  );
  const { applicationId, guildId, developerId } = data;
  need(snowflake(applicationId) && snowflake(guildId) && snowflake(developerId));
  function roles(ids: unknown) {
    need(
      Array.isArray(ids) &&
        ids.every(snowflake) &&
        !ids.some((id) => id === guildId) &&
        new Set(ids).size === ids.length,
    );
    return Object.freeze([...ids] as string[]);
  }
  const playerRoleIds = roles(data.playerRoleIds);
  const managerRoleIds = roles(data.managerRoleIds);
  need(playerRoleIds.length > 0);
  need(!managerRoleIds.some((id) => playerRoleIds.includes(id)));
  return Object.freeze({
    ...publicSource(data.origin, data.sourceUrl, data.revision),
    applicationId,
    guildId,
    developerId,
    playerRoleIds,
    managerRoleIds,
  });
}

let current: Deployment | undefined;
export function installDeployment(text: string) {
  need(!current);
  try {
    current = parseDeployment(JSON.parse(text));
  } catch {
    throw Error("受保护的部署配置校验失败");
  }
  return current;
}
export function deployment() {
  return current;
}
