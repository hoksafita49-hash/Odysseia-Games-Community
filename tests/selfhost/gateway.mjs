// 只在测试创建的临时克隆内引入。替身不解析令牌，也没有访问网络的路径。
import { existsSync, readFileSync, writeFileSync as saveCommand } from "node:fs";
import { join } from "node:path";

const id = (n) => String(10n ** 17n + BigInt(n));
const app = id(1);
const server = id(2);
const mockRoot = "/home/game-runner/odysseia/production/state/discord";
const mockFile = join(mockRoot, "test-commands.json");
const load = () => (existsSync(mockFile) ? JSON.parse(readFileSync(mockFile, "utf8")) : []);
const config = JSON.parse(
  readFileSync(join(process.env.CREDENTIALS_DIRECTORY, "deployment"), "utf8"),
);
if (
  config.applicationId !== app ||
  config.guildId !== server ||
  config.origin !== "https://play.example.org"
)
  throw Error();
globalThis.fetch = async (url, opts) => {
  const route = `https://discord.com/api/v10/applications/${app}/guilds/${server}/commands`;
  const commands = load();
  if (opts.method === "PATCH" && process.argv.includes("--register")) {
    const command = commands.find((item) => item.name === "桌游" && url === route + "/" + item.id);
    const body = JSON.parse(opts.body);
    if (
      !command ||
      Object.keys(body).join() !== "description" ||
      typeof body.description !== "string"
    )
      throw Error();
    command.description = body.description;
    saveCommand(mockFile, JSON.stringify(commands), { mode: 0o600 });
    return Response.json(command);
  }
  if (url !== route) throw Error();
  if (opts.method === "GET") return Response.json(commands);
  if (opts.method !== "POST" || !process.argv.includes("--register")) throw Error();
  const body = JSON.parse(opts.body);
  const expected = ["桌游", "神秘小游戏", "游戏管理", "全服游戏管理", "游戏设置"];
  if (!expected.includes(body.name) || commands.some((item) => item.name === body.name))
    throw Error();
  const entry = {
    ...body,
    id: id(30 + commands.length),
    application_id: app,
    guild_id: server,
  };
  commands.push(entry);
  saveCommand(mockFile, JSON.stringify(commands), { mode: 0o600 });
  return Response.json(entry);
};
globalThis.WebSocket = class TestGateway {
  readyState = 1;
  constructor(url) {
    if (url !== "wss://gateway.discord.gg/?v=10&encoding=json") throw Error();
    queueMicrotask(() => this.emit({ op: 10, d: { heartbeat_interval: 2000 } }));
  }
  emit(packet) {
    this.onmessage({ data: JSON.stringify(packet) });
  }
  send(raw) {
    const { op } = JSON.parse(raw);
    if (op === 1) queueMicrotask(() => this.emit({ op: 11, d: null }));
    else if (op === 2)
      queueMicrotask(() =>
        this.emit({
          op: 0,
          t: "READY",
          s: 1,
          d: {
            application: { id: app },
            user: { id: app, bot: true },
            session_id: "synthetic",
            resume_gateway_url: "wss://gateway.discord.gg",
          },
        }),
      );
    else throw Error();
  }
  close(code) {
    this.readyState = 3;
    queueMicrotask(() => this.onclose({ code }));
  }
};
