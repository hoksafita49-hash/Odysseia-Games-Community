# 独立 Worker 的离线装配

[返回首页](../README.md) · [发布门禁](RELEASE.md) · [第三方声明](../THIRD_PARTY_NOTICES.md)

[装配命令](../deploy/community/stage.mjs)为已构建的六款网页生成一个独立目录，包含两个 Worker、站点资源、许可和文件摘要。**装配完成后没有公开路由，入口保持关闭。** 命令不调用 Wrangler，不接触云账号，不上传文件，不写入生产配置，也不会切换已有站点。

站点 Worker 先检查来源、方法和开关，再从 `ASSETS` 读取网页。游戏请求经 `INTERNAL` 服务绑定交给内部 Worker，由它通过 `GAME` 绑定转发给独立的游戏服务。游戏进程和 Bot 的安装、凭据、数据库与备份均在此目录之外。单机自托管使用另一条部署路径。

## 1. 明确网页的公开地址和源码版本

使用项目规定的 Node.js 24 与已冻结安装的依赖。在仓库根目录、同一个终端和同一份已核定的源码上完成以下步骤。以下域名和仓库路径只用于示意。请先指定自己维护的 HTTPS 站点及可以公开读取完整对应源码的独立地址。

```sh
export ODYSSEIA_REVISION="$(git rev-parse --verify 'HEAD^{commit}')"
export ODYSSEIA_ORIGIN=https://play.example.org
export ODYSSEIA_SOURCE_URL="https://code.example.org/community/games/tree/$ODYSSEIA_REVISION"
unset NODE_ENV
pnpm exec tsc -b
pnpm build:six-web
```

- `ODYSSEIA_ORIGIN` 只含规范 HTTPS 来源，不带路径、末尾斜线、查询串或端口。避免使用浏览器预览域名。
- `ODYSSEIA_REVISION` 为本版本的 40 位小写提交号。应从已批准且工作区干净的版本构建。脚本检查公开字段和构建的一致性，不能证明提交已获准。
- `ODYSSEIA_SOURCE_URL` 应在独立 HTTPS 来源上指向该提交的完整源码，路径中须含完整提交号或以提交号命名的 `.tar.gz`、`.zip`。不要使用临时授权链接、默认分支或私有仓库地址。此版本的站点 Worker 仅提供游戏资源，没有源码托管路由。
- 只取 `apps/web/.cache/six-client/dist`。默认页面、四款构建、`NODE_ENV=test` 对应的验收构建和未指定正式来源的网页均不可用。已有同版构建时可直接复用，保持三项环境变量一致。

## 2. 在仓库外准备两份独立的 JSON

以[站点模板](../deploy/community/site.wrangler.example.json)和[内部模板](../deploy/community/origin.wrangler.example.json)为起点，在受控的新目录各复制一份。命令要求严格 JSON，不接受附加字段、私有凭据、脚本参数、路由或开放开关。仅修改下表列出的字段。

| 配置 | 字段 | 本地演练示例 |
| --- | --- | --- |
| `site.wrangler.json` | `name` | `demo-games-public` |
| `site.wrangler.json` | `services[0].service` | `demo-games-internal` |
| `origin.wrangler.json` | `name` | `demo-games-internal` |
| `origin.wrangler.json` | `vpc_services[0].service_id` | `synthetic-service` |

两个 Worker 的名称须不同，站点的 `INTERNAL` 绑定必须与内部 Worker 的名称相符。名称采用小写字母、数字和短横线，首字符为字母或数字，最多 63 个字符。`GAME` 的示例值只用于本地走通配置，脚本不会查询服务是否存在。真实装配时由部署者在受控目录中指定已核准的服务标识。不要把账号、令牌、私有部署文件或服务标识提交到公开项目。

保持模板中的 `routes` 为空数组，`workers_dev`、`preview_urls`、`upload_source_maps`、观测开关保持关闭。`assets.directory` 固定为 `./static`，绑定名为 `ASSETS`，`run_worker_first` 必须为真。两份配置都不含 `vars`。内部 Worker 不应配置任何公开入口。

## 3. 生成新目录

假设上一步的受控目录为 `../edge-input`。第三个参数是尚不存在的输出目录，其父目录应已存在。每次装配都使用新路径。

```sh
node deploy/community/stage.mjs \
  ../edge-input/site.wrangler.json \
  ../edge-input/origin.wrangler.json \
  "../edge-$ODYSSEIA_REVISION"
```

命令先在内存中按六款正式配置复建，对照已生成网页的文件集合与每个文件的原始字节，检查六款模块、源码入口和第三方声明。发现缺件、旧版本、多余文件、非预期格式、链接或错误来源会停止。复建不覆盖已有网页。换过源码、打包环境或三项公开参数后，应重建网页再装配。

只有原始模板中唯一的示例站点字符串会在输出副本里替换。两个 Worker 复用同一个 `pages/_worker.js`。游戏运行包仍按[现有发布打包器](../deploy/community/vps/production/release.py)另行生成，不修改 `runtime.tar.gz`、`client.tar.gz`，也不使用本目录代替发布核验。

| 输出 | 用途 |
| --- | --- |
| `site-worker.mjs`、`site.wrangler.json` | 站点 Worker 及默认关闭的静态绑定 |
| `origin.js`、`origin.wrangler.json` | 内部 Worker 及单一 `GAME` 绑定 |
| `pages/_worker.js` | 同源、回调和 WebSocket 判定。由上述两个模块引用 |
| `static/` | 与六款构建逐字节相同的网页和资源，含 `THIRD_PARTY_NOTICES.txt`，对应[网页声明原文](licenses/browser.txt) |
| `LICENSE`、`stage.json` | 项目许可，以及本站版本、公开地址、逐文件 SHA-256 和 `deployed=false` |

仅 `static/` 用于静态绑定。不要发布整个目录或单独暴露内部 Worker。清单最后写入，不包含清单本身。成功时标准输出包含 `status="staged"`、`deployed=false`、清单登记的文件数和清单 SHA-256。命令失败或没有完整清单时，不使用该输出。保留原版本，排查后另选目录。摘要须与独立可信记录比对，不能单凭一份清单认定来源。

## 4. 离线核验和接入边界

```sh
node --test deploy/community/stage.test.mjs deploy/community/site-worker.test.mjs deploy/community/edge.test.mjs
```

测试临时生成合成绑定，不需要 Cloudflare 账户。默认关闭时站点返回 503。只在内存中模拟已放行的状态，验证首页、邀请页、静态声明、源码入口和会话请求的传递。错误站点以及静态目录之外的配置和清单不会对外提供。

真正开放前还须单独确认域名、源码地址匿名可读、两个独立 Worker 的绑定、内部服务、私有连通、Discord 回调和可回退的旧版本。实际访问 `/` 与 `/invite`，检查登录页和大厅的“本版本源码”链接指向该提交，`/THIRD_PARTY_NOTICES.txt` 的内容与核准版本一致。另验 WebSocket、本人原席恢复和旧页面资源。离线命令未接入这些实际服务，也不设置 `COMMUNITY_OPEN`。生产切换和发布授权参见[发布门禁](RELEASE.md)。
