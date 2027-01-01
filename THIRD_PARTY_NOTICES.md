# 第三方组件与素材声明

本项目有权授权的软件采用 [AGPL-3.0-only](LICENSE)。第三方代码、素材和可独立安装的工具保留各自许可及署名。项目许可标识的含义见 [SPDX](https://spdx.org/licenses/AGPL-3.0-only.html)。分发或提供修改后的网络服务时，请一并查阅 [AGPL 第 4 至 6 条及第 13 条](https://opensource.org/license/agpl-3.0)。

## 分发时保留哪些文件

| 分发内容 | 需保留的声明 |
| --- | --- |
| 源码 | [项目许可](LICENSE)、本说明、[依赖索引和原文](docs/licenses/README.md)、[素材说明](docs/ASSETS.md)、图标目录中的许可及各源文件原有署名 |
| 六款网页 | [网页第三方声明](docs/licenses/browser.txt)。正式构建会复制为 `THIRD_PARTY_NOTICES.txt`，发布网页时请保留该文件和可访问的源码入口 |
| 服务端和 Bot | [服务端第三方声明](docs/licenses/server.txt)、项目许可及依赖原有文件头、许可与通知。六款运行包另附这两份独立文本 |
| 工具、容器或离线依赖包 | 按实际组件核对[工具及其他声明](docs/licenses/tools.txt)，保留随包许可、通知及相应源码获取信息 |

以上声明用于随附署名。转交实际程序时还应核实相应的源码、修改标记及许可义务。自行添加的字体、图像、音频、数据库、运行时、容器镜像、浏览器、外部服务和部署环境应单独核对。

## 依赖与内嵌代码

[pnpm 锁文件](pnpm-lock.yaml)包含 223 项项目依赖，另有 pnpm 与 16 个平台包。[逐包索引](docs/licenses/README.md)记录包名、版本、直接或传递关系、清单声明及原文所在位置。可用 `node scripts/licenses/check.mjs` 离线核对。

[补充来源表](docs/licenses/SOURCES.md)记录单看包清单容易遗漏的内容，包括 Socket.IO 引入的解析器、Redis 客户端中按 Apache-2.0 授权的代码、PostgreSQL 函数移植以及 Node.js 代码片段。

**有一项上游声明需要确认。** Socket.IO 的 `dist/uws.js` 引用了 uwebsocket-serve。该项目的 [npm 清单](https://registry.npmjs.org/uwebsocket-serve/1.0.8)标 ISC，[上游 README](https://github.com/kolodziejczak-sz/uwebsocket-serve/blob/2e0e6052caaa4e74f2036eca99b1e4b73287dfd3/README.md)标 MIT。服务端声明保留了两套条款及原项目来源。对外再分发含这段代码的整包前，应确认实际适用条款。

## 游戏实现与素材

Discord 小游戏的玩法、默认参数和统计设计参考 [ESSEX-CV9/ManageBot 的 mystery 模块](https://github.com/ESSEX-CV9/ManageBot/tree/05774f8905afd39150aa45d09762522e782b255c/src/modules/mystery)，参考版本为 `05774f8905afd39150aa45d09762522e782b255c`，见[上游 GNU AGPL v3 许可原文](https://github.com/ESSEX-CV9/ManageBot/blob/05774f8905afd39150aa45d09762522e782b255c/LICENSE)。本项目在 [apps/bot/src/mystery](apps/bot/src/mystery/) 以 TypeScript 独立实现规则、交互与状态保存，接入本项目的 Bot 和区域授权系统。运行时无需安装上游 Bot。

六款游戏的规则入口位于[象棋](games/xiangqi/src/board.ts)、[斗地主](games/doudizhu/src/plays.ts)、[两种麻将的共享规则](games/mahjong/src/core/shapes.ts)、[炸弹猫](games/bomb-party/src/round.ts)和[骗子酒馆](games/bluff-deck/src/fog-harbor.ts)。这些引擎的源码导入仅指向本地模块、工作区公共包及 Node.js 内置模块。本版未发现独立第三方棋类或牌型引擎依赖。导入关系和源码注释不能证明所有算法实现、文案或贡献的权属。引入外部实现时请记录具体文件、版本、作者、修改和许可。

57 份图标文件对应 [lucide-static 0.468.0](https://registry.npmjs.org/lucide-static/0.468.0)，其中包含源自 Feather 的部分。两处目录均保留了原声明。

- 网页组件附有 [Lucide ISC](packages/ui/src/icons/LICENSE) 和 [Feather MIT](packages/ui/src/icons/LICENSE-Feather)。
- 交互原型附有 [Lucide ISC](docs/design/d/icons/LICENSE) 和 [Feather MIT](docs/design/d/icons/LICENSE-Feather)。

其余图像、图形、牌面与声音的范围见[素材说明](docs/ASSETS.md)。项目名称、标志和第三方商标用于标识各自来源。自行部署时请清楚标示运营主体。
