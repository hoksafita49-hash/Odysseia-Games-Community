# 配置一份独立服务

[部署步骤](DEPLOY.md) · [Discord 接入](DISCORD.md) · [更新和回退](OPERATIONS.md)

一套实例绑定一个 Discord 应用、一个服务器和一个 HTTPS 来源。启动器统一生成 Bot、后端和网页所需的版本信息。使用者无需改源码、测试脚本或前端常量。

## 私有目录

在干净的 Git 克隆中运行 `node deploy/selfhost/manage.mjs init`。默认位置为 `$HOME/.config/odysseia-games`，也可在初始化前用 `OG_HOME` 指定仓库外的绝对路径，以后沿用同一目录。不要使用链接、共享主目录或云盘同步目录。Linux 下让运行部署命令的用户拥有这些文件，目录权限 `0700`，文件 `0600`。密钥文件采用 UTF-8 无 BOM 的一行纯文本，可有一个末尾 LF，无空格、引号、变量名或 `Bot ` 前缀。

部署者只需填写 `settings.json`、`clientSecret` 与 `botToken`。在安全的编辑器内填写，不要把密钥作为参数传给命令或放在源码目录的 `.env` 中。根目录的 [.env.example](../.env.example) 只演示本机隔离开发，部署命令不会从中取得密钥。

### settings.json

参照[空白模板](../deploy/selfhost/settings.example.json)。下面的域名和数字都是示例，需换成本社区的实际值。

```json
{
  "origin": "https://play.example.org",
  "sourceUrl": "https://github.com/your-org/your-fork/tree/{revision}",
  "applicationId": "100000000000000001",
  "guildId": "100000000000000002",
  "developerId": "100000000000000003",
  "playerRoleIds": ["100000000000000004"],
  "managerRoleIds": ["100000000000000005"],
  "port": 8080
}
```

| 字段 | 要求 |
| --- | --- |
| `origin` | 玩家浏览器实际使用的 HTTPS 源，域名小写，不带路径、端口或末尾斜杠。回调路径固定为 `/api/v1/auth/discord/callback` |
| `sourceUrl` | 完整 HTTPS 地址，恰好一个 `{revision}`，示例见下节。不得含凭据、查询串或片段 |
| `applicationId` | 同一个应用同时提供 Bot 和 OAuth2 |
| `guildId` | 仅此服务器可以使用本实例 |
| `developerId` | 拥有开发者管理权限的 Discord 用户 ID |
| `playerRoleIds` | 非空列表。具备其中任一角色才可登录游戏，开发者及管理者同样适用 |
| `managerRoleIds` | 获得本服游戏管理权限的角色，可为空。为空时仅开发者能设区。管理身份不附带玩家资格 |
| `port` | 宿主回环 TCP 端口，整数 1024–65535，供 HTTPS 代理连接 |

所有 Discord ID 均使用十进制字符串，17–20 位，不能有前导零。身份组不得重复或交叉，不能填写代表全体成员的服务器 ID。模板中的空项不会获准运行。服务器、开发者、身份组和应用均由部署所有者维护。普通管理者只能管理本服获准区域内的业务。管理指令不写核心配置。修改身份范围时按[维护说明](OPERATIONS.md)显式应用。

### 单独保存的文件

| 文件 | 来源与用途 |
| --- | --- |
| `clientSecret`、`botToken` | 部署者自己的 Discord 应用。分别供游戏 API 和 Bot 使用 |
| `postgresAdmin`、`postgresPassword` | 初始化器为 PostgreSQL 管理和应用角色分别生成随机口令 |
| `redisPassword` | 独立缓存的随机口令。存储服务只在专用网络回环内提供 |
| `sessionSecret`、`backupKey` | 分别保护会话数据与备份。离线单独保管原值，恢复时两者都要匹配 |
| `instance`、`binding.json`、`compose.env` | 实例标识、持久资源绑定与隔离环境文件。由工具管理，保留空的 `compose.env` |
| `releases/`、`active.json` | 构建清单、版本配置、已验证镜像标识和运行版本记录，维护与回退需要这些文件 |
| `backups/` | 加密备份。另存独立副本、核验并制定保留周期，详见[数据库维护](DATABASE.md) |

独立部署默认提供专用 PostgreSQL 和 Redis，固定的内部名称及端口只在本实例使用。无需通过本机对外端口暴露存储。服务运行时只装载所需凭据。不要给浏览器、Worker、Actions 作业或普通容器传递整套私有配置。

## 提供对应源码

本项目软件采用 [GNU AGPL 第 3 版](../LICENSE)，SPDX 标识为 [AGPL-3.0-only](https://spdx.org/licenses/AGPL-3.0-only.html)。按 [GNU AGPL 第 13 条](https://www.gnu.org/licenses/agpl-3.0.html#section13)，如果你修改程序并让用户通过网络与修改版交互，请向所有这些用户显著提供通过网络免费取得该版本对应源码的机会。应提供常规方式可取得的机器可读源码，包括实际修改、所需接口、构建与安装脚本等，具体范围见协议第 1 条。分发副本还须遵守相应的署名、修改说明和其他许可要求。

1. 把你实际使用的完整版本置于用户可访问的源码站，保留历史版本的可下载性。可用 `https://github.com/your-org/your-fork/tree/{revision}` 或 `https://code.example.org/sources/{revision}.tar.gz`。不要指向浮动分支、缺少修改的上游或需付费、申请权限的地址。
2. 启动器从干净工作树的 Git HEAD 取得 40 位小写提交号并替换占位符。网页和 Bot 的“本版本源码”链接显示短号，实际地址包含完整提交号。密钥、账号数据、日志和数据库内容留在部署者的保护范围内。
3. 每次发布或回退后，用未登录源码站的浏览器分别从大厅及 Discord 帮助打开入口，核对最终地址、完整提交和独立构建能力。`check` 仅校验本地格式，不能证明外部地址可访问。

## 自行装配

默认 Compose 已处理以下细节。定制部署者可复用[配置校验器](../packages/core/src/deployment.ts)。网页构建只传三项公开变量 `ODYSSEIA_ORIGIN`、`ODYSSEIA_SOURCE_URL`、`ODYSSEIA_REVISION`，后两项必须指向同一确定提交。严格区分 `NODE_ENV=test` 生成的本机验收目录和 `pnpm build:six-web` 的发行目录。

Linux 启动器的 `deployment` 文件是从上述设置移去 `port`、展开 `sourceUrl`、补入 `revision` 后的单行 JSON。使用 UTF-8 无 BOM，可带一个末尾 LF。由受保护的服务凭据目录提供给 Bot、注册与刷新任务及 API，具体权限见 [linux-runtime.mjs](../apps/bot/linux-runtime.mjs)。不要把核心配置改成由网页参数、Discord 消息、角色名称或环境自动推断。
