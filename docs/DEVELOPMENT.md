# 本地开发与验证

从仓库根目录执行命令。下文的环境变量写法使用 Bash，适合 Linux、macOS 和 Windows 上已接通本机 Docker 的 WSL。若只想看规则或找代码入口，先读[六款游戏](GAMES.md)与[架构](ARCHITECTURE.md)。

## 选择合适的环境

| 你想做什么 | 从哪里开始 | 需要什么 |
| --- | --- | --- |
| 改引擎、协议、组件或单测 | [安装和构建](#安装和构建) | Node.js、pnpm |
| 在本机改 Vue 页面、查看 HTTP 和依赖状态 | [基础服务](#基础服务) | 本机 Docker、Compose、两个终端 |
| 让多人在浏览器里登录、邀请、开局、切回和观战 | [六款合成联机](#六款合成联机) | Chromium，脚本提供合成身份和内存存储 |
| 验证迁移、回执、断线与停服恢复 | [独立临时库](#独立临时库) | 本机 Docker、固定镜像，部分用例还用 Chromium |
| 运营自己的六款社区站点 | [独立部署](DEPLOY.md) | 自己的 HTTPS 站点、Discord 应用与独立存储 |

开发测试请用干净副本，不放真实令牌、会话、玩家记录或备份。下文不需要 Discord 凭据。默认本机服务不会替你创建可登录的玩家。需要玩家身份时，选择合成联机用例。

## 安装和构建

- 仓库的 [.node-version](../.node-version) 固定 Node.js **24.24.0**。根 [package.json](../package.json) 接受 `>=24.14.0 <25`，要求 pnpm **12.30.1**。优先与 CI 版本对齐。
- [工作区](../pnpm-workspace.yaml)只使用根 [pnpm-lock.yaml](../pnpm-lock.yaml)。不要在子包另建锁文件。冻结安装若报告不一致，先核对提交、工具版本和依赖变更。
- 在自己的开发环境准备指定版本的 pnpm。若已经安装，可跳过第一行。

```sh
npm install --global --ignore-scripts pnpm@12.30.1
node --version
pnpm --version
pnpm install --frozen-lockfile --ignore-scripts
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

`pnpm typecheck` 检查工作区引用、测试类型和 Vue 模板。`pnpm test` 用 Vitest 跑单测，排除依赖真实存储的集成用例。`pnpm build` 先编译 TypeScript 工作区，再构建默认网页。只复核某项规则时，可以在构建后执行 `pnpm exec vitest run games/mahjong --maxWorkers=1`。

[任务入口](../local-run.ts)在本机默认限制并行测试和重任务。同一用户的多个工作树可能共用系统临时目录中的 `odysseia-heavy.lock`、`odysseia-server.lock` 和 `odysseia-web.lock`。看到占用提示时先检查其他终端，等已有任务正常退出。异常退出后，确认无任务持有该锁，才处理对应的空目录。不要用设置 `CI=true` 的方式抢占本机任务。

## 基础服务

根 [compose.yaml](../compose.yaml) 提供开发和集成测试各一对 PostgreSQL、Redis。本节用临时项目名隔离数据卷，端口仍是固定的。先确认下列端口空闲，Docker 指向本机 Linux 容器。已有其他项目占用时停止，保留它们的容器和数据。

| 用途 | 仅本机回环端口 |
| --- | --- |
| Vite 与基础服务 | 5173、3000 |
| 开发 PostgreSQL、Redis | 55432、56379 |
| 集成测试 PostgreSQL、Redis | 55433、56380 |

**终端一**　新开干净的 Bash，确保仓库根没有 `.env`。在同一终端生成本次独立的随机口令，避免打印或粘贴这些值。Compose 会按仓库中固定的镜像摘要准备两个环境。

```sh
export NODE_ENV=development
export AUTH_MODE=isolated
export COMPOSE_PROJECT_NAME="ody-dev-$(node -p 'crypto.randomUUID()')"
export LOCAL_PG_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')"
export LOCAL_REDIS_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')"
docker compose version
docker compose --profile test up -d --wait
pnpm migrate
pnpm migrate
pnpm test:integration
pnpm dev
```

第一次迁移应应用基础库 001–005，第二次不再新增。集成测试使用独立测试库。`pnpm dev` 编译并启动本地 API。已构建时可用 `pnpm start` 直接启动。修改服务端源码后停止当前进程，再执行 `pnpm dev`。

**终端二**　回到同一仓库，从回环地址验证服务并启动 Vite。

```sh
curl --fail http://127.0.0.1:3000/health
curl --fail http://127.0.0.1:3000/ready
pnpm dev:web
```

打开 [本地页面](http://127.0.0.1:5173/)。请使用该回环地址，来源校验会区分它和 `localhost`。`/health` 检查服务响应，`/ready` 还会核对数据库与缓存。隔离模式下没有登录会话时，`/api/v1/session` 返回 401 属于预期。普通 Vite 页面用于基础开发，六款牌桌需要下面的专用入口。

**结束本次临时环境**　两个终端分别按 Ctrl+C 停止前台进程。以下步骤会删除本节新建项目的数据卷。仅在终端一确认项目名仍是刚才生成的临时名称且数据可丢弃时执行。若需保留，省略 `--volumes` 并妥善保留本地连接设置。

```sh
docker compose -p "${COMPOSE_PROJECT_NAME:?}" --profile test ps
docker compose -p "${COMPOSE_PROJECT_NAME:?}" --profile test down --volumes
unset NODE_ENV AUTH_MODE COMPOSE_PROJECT_NAME LOCAL_PG_PASSWORD LOCAL_REDIS_PASSWORD
```

## 验证组合

### 浏览器与构建入口

安装工作区 Playwright 对应的 Chromium。Linux 环境需要补系统库时，可用 `pnpm exec playwright install --with-deps chromium`。其余情况执行下面的普通安装。在已运行 `pnpm build` 的干净副本上验证默认入口。

```sh
pnpm exec playwright install chromium
pnpm test:e2e --list
pnpm test:e2e --workers=1 --reporter=list
node --test apps/server/test/cookie.browser.ts
WEB_BROWSER=chromium node apps/web/test/browser.mjs
node tests/phase1/release.mjs --chromium --web-only
```

`pnpm test:e2e` 单独跑[界面原型](../tests/phase1/browser.spec.ts)。后面三条分别覆盖双标签 Cookie、默认 Vue 页的多视口与恢复、默认网页产物检查。修改六款页面时还需要匹配的构建。

| 构建命令 | 相对仓库根的输出 | 用途 |
| --- | --- | --- |
| `pnpm build` | `apps/web/dist/` | 默认网页，另有工作区包和服务的 `dist/` |
| `pnpm build:four-web` | `apps/web/.cache/four-client/dist/` | 四款共用入口的回环回归 |
| `NODE_ENV=test pnpm build:six-web` | `apps/web/.cache/six-qa-client/dist/` | 六款合成浏览器验证，允许本机回环 |
| `pnpm build:six-web`，未设置 `NODE_ENV=test` | `apps/web/.cache/six-client/dist/` | 六款站点网页，按配置绑定站点来源与对应源码 |

四款与六款网页命令只补编核心包并构建相应 Web 入口。涉及 Bot、服务端或规则引擎时先执行 `pnpm build`，确保服务端和浏览器使用同一份源码。

### 六款合成联机

以下用例用隔离身份模拟 Discord，使用本机 Socket.IO 连接。浏览器用例自动启动并关闭回环服务，无需另外开 Vite。先构建一次本机验收页，改过浏览器源码后重新构建。

```sh
NODE_ENV=test pnpm build:six-web
NODE_ENV=test node tests/phase1/release.mjs --six --chromium --web-only
NODE_ENV=test node tests/web-club/lab.mjs x1
NODE_ENV=test node scripts/friend-four.mjs --visibility x1
NODE_ENV=test node scripts/friend-four.mjs --browser fuse 5
NODE_ENV=test node scripts/friend-four.mjs --browser fog 4
```

- [大厅脚本](../tests/web-club/lab.mjs)默认使用内存存储。可把 `x1` 换成 `d1`、`m1`、`m2`、`fuse` 或 `fog`。覆盖分区、邀请、加入、准备、观战与离桌。桌面和手机视口是浏览器模拟，真机切后台与系统回收页面仍需单独验收。
- [好友组队脚本](../scripts/friend-four.mjs)默认挂载六款目录。`--visibility x1` 涵盖切屏、恢复、重载及手机登录返回。`--browser fuse 5` 可将人数改成 2–5，`fog` 固定四人。
- Bot 或房间逻辑改动可另跑下列命令。最后一条使用六款目录中的四款游戏检查同一实例停启和原席接回，派对桌另跑上述浏览器用例。

```sh
node --test tests/phase1/bot.qa.mjs
node --test apps/server/test/party-friend-rooms.mjs
node apps/server/test/party-friend-start.mjs --dist
NODE_ENV=test node scripts/friend-four.mjs
```

### 独立临时库

在已构建、没有 `.env` 的副本运行。准备本机 Docker Engine 和 Compose 插件。预取[固定镜像](../compose.yaml)时 Compose 要求两个配置值，可以只在下列子进程中生成。控制器会给每轮生成自己的口令。

```sh
LOCAL_PG_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')" \
LOCAL_REDIS_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')" \
docker compose --profile test pull postgres-test redis-test
```

按改动范围选用，逐条执行。控制器会核对资源归属，并在正常退出时回收本次资源。遇到占用时先停止，排查现有工作树和容器，不要全局清理。

| 命令 | 覆盖范围 |
| --- | --- |
| `node tests/party/storage-check.mjs` | 真实临时 PostgreSQL 和 Redis。核 001–005、旧库拒绝、007、并发抢位及回滚。两款派对桌经模拟好友入口停服接回，另四桌完成整局和再开 |
| `node tests/party/storage-check.mjs --direct` | 用另一套空库验证两款派对桌普通入口，核首步重复提交、动作回执和离桌回收 |
| `pnpm qa:y03 --upgrade` | 用随仓库校验过的 001–004 建空测试库并填入合成数据，实测升级至 005、重跑和旧数据保留 |
| `node scripts/phase1-recovery.ts` | 启停依赖，检查基础服务就绪与恢复 |
| `node scripts/phase1-recovery.ts --oauth --chromium` | 独立新库，模拟 Discord 登录与跨包核对 |
| `node scripts/phase1-recovery.ts --race --chromium` | 独立新库，双标签登录状态、Cookie 乱序和注销 |

[六款存储控制器](../tests/party/storage-check.mjs)直接使用本机 Linux Docker 套接字或 Windows Docker Desktop 的 Linux 引擎，映射回环 55561 和 56561。默认邀请流程还需 3061。两种模式不能并行。[恢复脚本](../scripts/phase1-recovery.ts)另用回环 55511、56511。`--oauth` 和 `--race` 必须分开跑。以上脚本不会访问真实 Discord。

### 检查六款站点产物

下例在干净 Git 克隆中使用示例域名，用于离线核对网页字节、视口、第三方声明和源码链接。进入浏览器的三项构建参数都是公开值，请勿附加凭据。构建与检查在同一子 Shell 中运行，确保来源、完整提交号和源码地址一致。

```sh
(
  set -e
  unset NODE_ENV
  export ODYSSEIA_REVISION="$(git rev-parse HEAD)"
  export ODYSSEIA_ORIGIN="https://play.example.org"
  export ODYSSEIA_SOURCE_URL="https://code.example.org/club/game/tree/$ODYSSEIA_REVISION"
  pnpm build:six-web
  node scripts/licenses/check.mjs --installed --browser
  node tests/phase1/release.mjs --six --chromium --web-only
)
```

该用例在浏览器中拦截请求，实际提供本次构建的文件，不会发布站点。真实自托管时请使用[部署工具](DEPLOY.md)，按所运行的提交提供自己的完整对应源码。不要部署回环入口、测试替身或示例域名构建。

## 提交前

查看[持续集成配置](../.github/workflows/ci.yml)中对应作业。修改依赖时核对根锁、[第三方声明](../THIRD_PARTY_NOTICES.md)和[许可记录](licenses/README.md)。涉及画面时核对[素材来源](ASSETS.md)。在有 Git 索引的克隆中，`python3 -B scripts/check-public.py` 检查已加入索引的文件，`git diff --check` 可检查未暂存的空白错误。

提交说明请写明涉及的玩法、运行命令、实际通过和未覆盖的场景。修改重连时至少核对切屏后仍在线、真实连接关闭后回原席、操作回执延迟、旧窗口命令被拒绝、另一台设备接管及旁观信息隔离。不要在 PR 中贴授权回调、完整邀请、原始会话或他人的牌局数据。详见[贡献指南](../CONTRIBUTING.md)。

## 视觉独立审查

独立审查者应按[视觉设计保护](ASSETS.md#视觉设计保护)核对 PR 实际差异和所有者本人明确同意的范围。功能或迁移授权不能代替美术确认。

1. 对照基线和待合并提交，检查图片、字体、CSS、组件、SVG、Canvas、绘图与打包脚本及最终引用。确认没有脚本覆盖已定稿原件。
2. 用相同合成数据对比桌面及手机实装截图，核对裁切、比例、颜色、清晰度与操作区。纯显示修复应保留原视觉设计。
3. 将已获同意的项目与额外变更分别列出。发现授权或技术问题时报告路径、证据、影响和处理建议，不自行换画。美术变更缺少前后对比图或所有者本人明确确认时不得合并。
