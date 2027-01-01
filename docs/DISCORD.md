# Discord 应用与区域

[独立部署](DEPLOY.md) · [配置字段](CONFIG.md) · [服务维护](OPERATIONS.md)

一套服务使用一份自己的 Discord 应用。需要有安装应用权限的服务器成员协助安装，并由部署者维护核心配置。请勿借用其他站点的应用、名称标识、凭据或玩家数据。

## 1. 建立应用和回调

1. 在 [Discord Developer Portal](https://discord.com/developers/applications) 为社区准备专用应用和 Bot。把 Application ID 写入 `applicationId`。将客户端密钥与 Bot 令牌分别写入私有目录 `clientSecret` 和 `botToken`。不要发送到聊天、Issue 或终端历史。
2. 在 OAuth2 的 Redirects 中登记 `origin` 加 `/api/v1/auth/discord/callback`。例如网页是 `https://play.example.org`，则完整回调为 `https://play.example.org/api/v1/auth/discord/callback`。大小写、协议和末尾斜杠都要一致。运行 `node deploy/selfhost/manage.mjs check` 复核地址。
3. 通过 Guild Install 为自己的服务器安装应用，选用 `bot` 和 `applications.commands`。网页登录另用 `identify` 和 `guilds.members.read` 获取本人身份和本人在目标服务器的资格。参见 [Discord OAuth2](https://docs.discord.com/developers/topics/oauth2) 和[应用指令](https://docs.discord.com/developers/interactions/application-commands)。
4. 使用 Gateway 接收交互。[当前实现](../apps/bot/src/gateway.ts)的 `intents` 为 0。无需启用特权内容、在线状态或全员名单订阅。勿为同一应用再部署第二个交互接收器，也不要同时配置接管同一批指令的 HTTP 交互地址。
5. 在 Discord 的开发者模式下复制服务器、用户与角色 ID，按[配置表](CONFIG.md)填写。先用范围有限的游戏区域核对权限。

## 2. 按功能授予权限

只在游戏实际使用的位置授予。按 [Discord 权限定义](https://docs.discord.com/developers/topics/permissions)同时检查角色设置和频道覆盖。

| 赋予对象 | 权限 | 用途 |
| --- | --- | --- |
| Bot | `VIEW_CHANNEL` | 查看目标位置，并核实用户的有效访问权 |
| Bot | `SEND_MESSAGES` | 在普通文字频道发布面板和成员明确请求的通知 |
| Bot | `SEND_MESSAGES_IN_THREADS` | 在已有论坛帖子或子区内发消息。父频道发送权限不能替代这一项 |
| Bot | `EMBED_LINKS`、`ATTACH_FILES` | 发布嵌入卡片和带头图的面板 |
| Bot | `READ_MESSAGE_HISTORY` | 核对已经绑定的原面板，避免重复发布 |
| 使用者 | `VIEW_CHANNEL`、`USE_APPLICATION_COMMANDS` | 看到实际位置并使用应用指令。服务器集成设置也应允许对应角色使用指令 |

私有子区还要保证 Bot 和参与者确实有访问权。使用已创建的帖子即可。无需授予 Administrator、管理身份组、管理频道或管理成员的权限。项目会复核成员在[实际频道和子区](https://docs.discord.com/developers/resources/channel#get-channel-member-permissions)的可见性。若 Discord 无法确认，该操作会被拒绝。私信被接收者关闭时，请改用对方同意的其他邀请方式。

## 3. 只注册目标服务器指令

先完成[初始化与准备](DEPLOY.md)。确认应用、服务器 ID 和回调无误后运行以下命令。注册会写入你自己的 Discord 服务器，启动或普通维护不会自动执行这一步。

```sh
node deploy/selfhost/manage.mjs register
node deploy/selfhost/manage.mjs up
node deploy/selfhost/manage.mjs status
```

[注册逻辑](../apps/bot/src/guild-commands.ts)仅核对目标应用在指定服务器的 `/游戏` 和 `/游戏管理`，不注册全局指令。只新增缺失的指令、更新可识别的描述或兼容选项。发生同名冲突时先核查，不清空命令列表。如需在升级时调整指令，请按[受控切换步骤](OPERATIONS.md)停流并核对旧版兼容性。

## 4. 授权区域和发布面板

### 论坛帖主和成员

论坛帖子默认关闭。请在目标帖子内使用以下指令，无需输入 ID。设置与查询仅本人可见，开启不会发出常驻面板。

| 指令 | 使用方式 |
| --- | --- |
| `/游戏 开放状态` | 能看到帖子的本服成员可查当前状态和授权来源 |
| `/游戏 自助开启` | 有玩家身份组的当前帖主可开放本帖，无需事先授权论坛。也可以在未开放提示中点「开启本帖游戏」 |
| `/游戏 自助关闭` | 帖主撤销自己的开放记录。新组局和再开停止，在局玩家仍可操作、重连和结算 |

开放后，能访问本帖并有本服玩家身份组的成员可用 `/游戏 面板` 开始游戏。相邻帖子互不影响。帖主不能修改管理组的直接授权、全论坛开启或排除记录。

### 开发者和管理组

开发者或已配置管理角色的成员在本服有权访问的位置操作。把下面的 `<位置ID>` 换成同服的文字频道、论坛、帖子或子区编号。

| 操作 | 指令 |
| --- | --- |
| 查看管理入口 | `/游戏管理 面板` |
| 允许选定位置 | `/游戏管理 区域 授权 id:<位置ID>` |
| 开放整个论坛，保留帖子排除 | `/游戏管理 区域 全论坛开启 id:<论坛ID>` |
| 查看已应用的规则 | `/游戏管理 区域 查询 id:<位置ID>` |
| 列出已授权与已排除的位置 | `/游戏管理 区域 列表` |
| 排除一个位置 | `/游戏管理 区域 排除 id:<位置ID>` |
| 删除本级记录，恢复上级规则 | `/游戏管理 区域 移除 id:<位置ID>` |
| 在当前位置发布或刷新常驻面板 | `/游戏管理 发布面板` |

- 「授权」指定帖子可直接开放该帖。普通论坛授权不会开放下属帖子，文字频道仍允许子区继承。
- 「排除」整个论坛或单帖优先于所有开放记录。要持续关闭，请用「排除」。要撤销本级记录，请用「移除」，再查询实际状态。移除论坛排除后，保留的单帖授权可重新生效。
- 区域列表标注帖主自助开启、管理组授权和全论坛开启。查询可核对本级记录及上级排除。授予游戏权限不会代替频道访问权或玩家身份组。
- 升级时保留原有单帖授权、排除及面板绑定。仅靠普通父论坛授权开放的旧帖将默认关闭。升级前请核对已有游戏专帖，必要时对专帖直接授权。详见[升级指引](OPERATIONS.md#2-仅在-discord-指令需要更新时注册)。

面板与服务器、频道和原消息绑定。常规刷新只更新已知消息。原帖被删除时，在同一位置手动发布，由 Bot 重新核对权限、绑定和原帖状态。如果回执不明，先检查现有消息和权限，保留操作中的占位文件，避免重复发帖。

## 5. 验收玩家路径

- 具有玩家身份组的成员用面板选游戏，也可用 `/游戏 面板`、`创建`、`加入`、`邀请`、`我的房间` 或 `帮助` 子指令。核实面板和帮助中的源码地址对应当前运行版本。
- 用个人入口登录并回到目标桌。验证邀请接受、拒绝、快速加入、观战和重连。不能用另一人的转发入口获得其资格。
- 分别核实仅有管理角色、没有资格、无权访问帖子、被排除子区的情况。普通玩家不能管理区域，管理者不能授予核心权限。
- 实机验证只使用本社区授权的人员和位置。请勿在自动测试中连接实际 Discord 服务。
