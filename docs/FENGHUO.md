# 烽火三国本机试玩

五人和八人经典身份局共用 FH-160-A1 的 160 张实体牌。共 48 名武将、43 种牌面和五个战场。身份、牌堆、行动时限和胜负由服务端裁决。免费局不计金币或正式战绩。

| 人数 | 主公 | 忠臣 | 反贼 | 内奸 |
| --- | --- | --- | --- | --- |
| 5 | 1 | 1 | 2 | 1 |
| 8 | 1 | 2 | 4 | 1 |

主公先选将，其余玩家再从各自候选中选择。主忠需保住主公并消灭反贼和内奸，反贼以主公阵亡取胜，内奸须独自存活。手牌与未揭晓身份按席位隔离。存活者发牌后可全桌聊天，濒死救援时暂停，阵亡后只看公开记录。整局结束后留桌玩家恢复聊天。

## 桌面与横屏

以下两张截图取自 Chromium 本机合成对局，横屏为浏览器触屏视口。

![五人局响应阶段](fenghuo/five.png)

![八人局横屏出牌区](fenghuo/eight-landscape.png)

## 一个人试一桌

按[开发指南](DEVELOPMENT.md)安装 Node.js 24、pnpm 12.30.1 和工作区依赖。使用干净终端，在仓库根目录执行以下命令。此过程不用 Discord 账号和外部数据库。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
export NODE_ENV=test ODYSSEIA_FENGHUO_QA=temporary
pnpm build:seven-web
node tests/fenghuo/play.mjs
```

PowerShell 将上面的 `export` 一行换成以下两行。

```powershell
$env:NODE_ENV = "test"
$env:ODYSSEIA_FENGHUO_QA = "temporary"
```

1. 打开 [本机大厅](http://127.0.0.1:5173/)。使用一个浏览器窗口，选择「烽火三国」五人或八人场。
2. 选「创建房间」并创建免费公开房，等待合成玩家自动补席。若选「和好友玩」，默认五人桌邀请合成玩家 2 至 5，八人桌邀请 6 至 12。也可以只邀请其中几位，再公开补位。
3. 点「准备」。选中武将再确认，出牌时先选牌，再点可用目标。点图鉴查阅武将、技能和卡牌。小屏幕请横屏使用。
4. 结算后选择「再来一局」。在运行脚本的终端按 Ctrl+C 可停止整个试玩，临时房间与会话不会保留。

服务只监听本机环回地址。一个进程只有一个手动试玩席，其他席位由独立的合成客户端控制。合成方只根据自己收到的可选操作行动，策略仅供联调。可在命令末尾指定 `5` 或 `8`，仅为指定模式准备补席玩家，编号从 2 开始。不向外部发送邀请。不要转发此端口或将试玩环境变量带入日常运行环境。

## 复验

停止试玩后，在同一测试终端中执行。浏览器测试需预先安装 Playwright 对应的 Chromium。

```sh
pnpm exec vitest run games/fenghuo-sanguo
node --test tests/fenghuo/check-players.mjs
node apps/server/test/fenghuo-seven.mjs --dist --loopback
node tests/fenghuo/browser.mjs 5
node tests/fenghuo/browser.mjs 8
```

浏览器测试使用各自独立的会话，经大厅邀请、入座、准备和选将，通过界面操作到结算，再核对下一局的房号、对局编号及席位。每种人数的截图与摘要在 `test-results/fenghuo-live/` 下。模拟身份的实测无法覆盖真实 Discord 授权、手机系统后台行为或真人决策。

存储专项使用本机 Docker 及仓库锁定版本的 PostgreSQL 和 Redis 镜像。先备好本地镜像，再单独执行 `node tests/fenghuo/storage.mjs`。脚本只操作自己为本次运行创建的临时容器。

## 运行边界

日常六款服务保持原有入口。七款宿主只在测试环境启用，模拟身份、自动补席和临时数据库迁移均不进入六款运行包。不要在现网执行测试目录中的 008 迁移。正式接入前须单独验证数据升级、原有席位恢复、发行包、真实 Discord 组队及访问权限。
