# Odysseia Games

**在 Discord 里约人，打开浏览器就能开桌。** Odysseia Games 是一个可以独立部署的多人桌游平台。一个社区使用自己的 Discord 应用、站点和数据存储，支持电脑和手机玩家在同一张桌上游戏。

> 本项目为独立开发的社区多人游戏平台，与相关商业游戏及其发行商不存在官方关联或合作关系。

[快速部署](docs/DEPLOY.md) · [网页桌游规则](docs/GAMES.md) · [Discord 小游戏](docs/MYSTERY.md) · [开发环境](docs/DEVELOPMENT.md) · [参与贡献](CONTRIBUTING.md) · [AGPL-3.0-only](LICENSE)

![网页大厅，玩家可选择游戏、查看房间和邀请](docs/images/lobby-desktop.png)

## 选一款游戏

| 游戏 | 人数 | 玩法 | 实际界面 |
| --- | ---: | --- | --- |
| 中国象棋 | 2 | 轮流行棋，借助棋钟、上一步和合法落点判断局势 | [棋盘](docs/images/x1-desktop.png) · [手机](docs/images/x1-mobile.png) |
| 斗地主 | 3 | 一人与两人对抗，叫抢、选牌、压制上手，先出完手牌 | [牌桌](docs/images/d1-desktop.png) · [手机](docs/images/d1-mobile.png) |
| 大众麻将 | 4 | 摸打、吃碰杠、听牌与和牌，按响应优先级裁决 | [牌桌](docs/images/m1-desktop.png) · [手机](docs/images/m1-mobile.png) |
| 四川麻将 | 4 | 换三张、定缺、血战到底，和牌后可继续看本局 | [牌桌](docs/images/m2-desktop.png) · [手机](docs/images/m2-mobile.png) |
| 炸弹猫 | 2–5 | 瞭望牌顶、探雷避险，把回合转派给对手 | [牌桌](docs/images/fuse-desktop.png) · [手机](docs/images/fuse-mobile.png) |
| 骗子酒馆 | 4 | 暗出、声明和质疑，判断其他玩家说的是真是假 | [牌桌](docs/images/fog-desktop.png) · [手机](docs/images/fog-mobile.png) |

<p align="center">
  <img width="29%" src="docs/images/lobby-mobile.png" alt="手机大厅">
  <img width="29%" src="docs/images/d1-mobile.png" alt="手机斗地主">
  <img width="29%" src="docs/images/m2-mobile.png" alt="手机四川麻将">
</p>

界面截图来自本项目网页，使用合成玩家和演示局面。[查看美术源文件、截图方法和授权范围](docs/ASSETS.md)。

## 从组队到再来一局

- 用 Discord 身份登录。玩家角色、管理角色和频道访问分别校验，未配置区域默认不开放。
- 私人房邀请好友，公开房快速加入，混合房为好友留座并开放其他空位。网页和 Bot 共享房间状态。
- 服务器判定动作与倒计时。切回页面、短暂断线和刷新后可以恢复原席，换设备接管需要本人确认。
- 房主选择是否允许观战。旁观者只接收公开信息。房间聊天和互动随对局阶段切换权限。
- 网页桌游支持原桌再开与换游戏，保持免费，不开启金币、正式战绩或排行榜。

## 直接在 Discord 玩

用 `/桌游` 组队进入网页。想留在频道里玩时，用 `/神秘小游戏` 选择自刎归天、取名字好麻烦、死斗、恶魔轮盘或加压轮盘。多人小游戏通过临时招募卡和按钮操作，战绩和排行榜仅查询者可见。

小游戏默认关闭。**参与可能触发本服真实禁言或修改昵称。** 开放前请先阅读[玩家规则与效果说明](docs/MYSTERY.md)及[Bot 权限清单](docs/DISCORD.md#2-按功能授予权限)。

## 独立部署

准备一个干净的 Git 克隆、Node.js 24、Docker Compose、支持 WebSocket 的 HTTPS 域名和自己的 Discord 应用。先读[首次安装](docs/DEPLOY.md)和[Discord 配置](docs/DISCORD.md)，再在仓库根目录执行。

```sh
node deploy/selfhost/manage.mjs init
# 在仓库外填写 settings.json、botToken 和 clientSecret
node deploy/selfhost/manage.mjs check
node deploy/selfhost/manage.mjs prepare
# 以下两步会接入你自己的 Discord 应用，在指定服务器注册指令并启动服务
node deploy/selfhost/manage.mjs register
node deploy/selfhost/manage.mjs up
node deploy/selfhost/manage.mjs status
```

帖主和子区创建者用 `/游戏设置` 选择游戏。管理组用 `/游戏管理 设置` 指定频道或论坛，用 `/全服游戏管理` 管理全服限制和桌游常驻面板。详见[区域管理说明](docs/DISCORD.md#4-授权区域和发布面板)。

游戏配置、密钥和备份不进入源码。部署修改版时，把 `sourceUrl` 指向你自己的完整对应源码，使用 `{revision}` 固定运行版本。

[配置字段](docs/CONFIG.md) · [数据库、备份与恢复](docs/DATABASE.md) · [更新和回滚](docs/OPERATIONS.md) · [主线保护](docs/GITHUB.md) · [发布流程](docs/RELEASE.md)

## 代码导航

Vue 3 与 TypeScript 构建浏览器界面，Node.js 提供 HTTP、Socket.IO 与 Bot 服务。PostgreSQL 保存权威记录，Redis 提供临时状态。工作区用 pnpm 管理。

| 路径 | 主要内容 |
| --- | --- |
| [apps/web](apps/web/) | 网页大厅、桌面和移动牌桌、重连与观战 |
| [apps/server](apps/server/) | 登录、房间、对局、状态投影及实时通信 |
| [apps/bot](apps/bot/) | Discord Gateway、指令、邀请、桌游面板和[小游戏](apps/bot/src/mystery/) |
| [games](games/) | 六款游戏的规则引擎，两种麻将共享基础模块 |
| [packages](packages/) | 协议、认证、数据库迁移、规则接口及公共工具 |
| [deploy](deploy/) · [tests](tests/) | 独立部署、发布校验及联机回归 |

[架构与数据边界](docs/ARCHITECTURE.md) · [本地开发和测试](docs/DEVELOPMENT.md) · [烽火三国本机试玩](docs/FENGHUO.md) · [版本变化](CHANGELOG.md)

## 贡献与许可

欢迎通过 Fork 和 Pull Request 改进游戏。请先看[贡献指南](CONTRIBUTING.md)。涉及玩家隐私和安全的问题请使用[私下报告途径](SECURITY.md)。

本项目有权授权的软件采用 **GNU Affero General Public License v3.0 only**。见[完整协议](LICENSE)和[对应源码说明](docs/CONFIG.md#提供对应源码)。保留原作者署名与许可。项目名称、服务身份及第三方内容另见[第三方声明](THIRD_PARTY_NOTICES.md)、[作者与署名](AUTHORS.md)和[素材说明](docs/ASSETS.md)。
