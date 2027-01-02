# 从空白主机部署

**适用场景**　一个社区、一套 Discord 应用、一个对外 HTTPS 站点和一份权威房间服务。本文以自有 Linux 主机和 Docker Compose 为例。无需索取原站的文件、令牌或数据。请先在隔离主机上演练，避免在运行目录上试装。

## 1. 准备

- 安装 Git、Node.js 24（见 [.node-version](../.node-version)）、Docker Engine 和支持 `docker compose up --wait`、`start_interval` 的 Compose 插件。本文命令均在仓库根目录执行。部署用户需要本机 Docker 权限，请勿向外部贡献者授予该权限。
- 在自己的源码托管站克隆要运行的版本。使用完整 Git 克隆，选定干净提交并保留仓库。下载的网页产物或没有 Git 元数据的压缩包不能独立定位运行版本。
- 准备 HTTPS 域名、同机反向代理或隧道、专用 Discord 应用。确认域名与回调地址一致，支持 WebSocket 升级。请先保持外部入口关闭。
- 准备磁盘空间容纳构建缓存、当前与上一版镜像、数据库、日志及独立还原副本。确认能访问 npm 和镜像库。不要把不受信任的仓库挂到正式主机。

```sh
node --version
docker compose version
docker info --format '{{.ServerVersion}}'
git status --porcelain
git rev-parse HEAD
node deploy/selfhost/manage.mjs init
```

`init` 只在新目录创建文件。默认私有目录为 `$HOME/.config/odysseia-games`。要自选位置，请在执行前 `export OG_HOME=/srv/odysseia-private`，确保是源码树外的无链接绝对路径，后续命令使用同一用户和目录。

## 2. 配置你的社区

编辑私有目录的 `settings.json`、`clientSecret` 与 `botToken`。按照[配置表](CONFIG.md)和 [Discord 接入指南](DISCORD.md)设置来源、对应源码地址、应用及角色。其余口令由初始化器独立生成。保留其权限，不要将这些文件移动到源码目录，也不要把令牌作为命令行参数。修改后的源码应在自己可公开获取的提交中，不能将运行版本的链接指回不含修改的上游。

```sh
node deploy/selfhost/manage.mjs check
node deploy/selfhost/manage.mjs prepare
```

`check` 检查本地格式并打印应登记的回调地址，不验证外部凭据、网络或源码可达性。`prepare` 从该提交的 Git 归档构建两个本地镜像，建立独立 PostgreSQL、Redis 和卷，检查或迁移空库，不启动 Bot。重复执行应显示 `schema 007 OK, applied 0`。首次初始化应为 6 项。恢复旧站应改用[空实例恢复](DATABASE.md#在空实例恢复)，不能先对目标库执行 `prepare`。

## 3. 接通同源入口

默认只在宿主 `127.0.0.1:8080` 提供 HTTP。Docker 内部使用 Nginx 和专用回环网络，公网只接入上层 HTTPS 代理。以下是宿主 Caddy 的最小示例，换成 `origin` 中的真实域名。请预先核对 DNS、TLS 和防火墙。

```caddyfile
play.example.org {
    reverse_proxy 127.0.0.1:8080
}
```

代理须保留原始 Host、Origin、Cookie、WebSocket Upgrade 和路径，关闭所有身份与房间接口的缓存及查询串日志。不要重写 `/invite` 或转发到其他来源。数据库、Redis、Docker 管理接口和 API 内部端口不接公网。可用自有隧道将同一 HTTPS 主机转发到该回环端口。采用独立 Worker 才需要[边缘装配说明](EDGE.md)。

## 4. 启动

以下命令会使用你设置的 Discord 应用。`register` 只在指定服务器注册或核对[五组指令](DISCORD.md#3-只注册目标服务器指令)，`up` 启动一个 API 写入者、一个 Bot 与一个网页入口，逐一等待就绪。没有你的应用和服务器权限时请停在上一步。

```sh
node deploy/selfhost/manage.mjs register
node deploy/selfhost/manage.mjs up
node deploy/selfhost/manage.mjs status
node deploy/selfhost/manage.mjs backup
```

确认五个服务正常，备份的隔离试恢复成功。从允许访问的网络检查 `/` 和 `/invite` 页面，匿名访问 `/api/v1/session` 应返回 401，`/ready` 不应对外提供。再验证页面和帮助卡的源码链接可以匿名取得同版完整源码。备份密钥请另存于受保护的离线位置。详见[维护和回退](OPERATIONS.md)。

## 5. 向玩家开放

在 Discord [设置游戏区域](DISCORD.md#4-授权区域和发布面板)。如需桌游常驻面板，由管理组或开发者在 `/全服游戏管理` 中发布。用有资格的成员完成一次登录、建桌、邀请、准备、开局、断线恢复、结算与再开，核实无玩家角色或无区域访问权的人不能进入。检查旁观视角。确认所有者同意后再扩大区域范围。每个独立部署由部署者自行负责运行、合规及数据维护。

## 常见问题

| 现象 | 排查步骤 |
| --- | --- |
| 配置被拒绝 | 核实 ID 是字符串，角色不重叠，`origin` 无结尾斜杠，`sourceUrl` 只含一个版本占位，文件仅当前用户可读写 |
| 无法构建 | 检查 Git 工作树、冻结锁、Node 版本、Docker 的镜像拉取与磁盘。不要在源码树中存放临时配置 |
| Bot 不就绪 | 先确认已安装应用，核对 Bot Token 对应的应用与四组服务器指令。有同名未知指令时先调查归属，不能批量覆盖 |
| 登录返回错误站点 | 核对 Discord 的 Redirect URI、`origin`、反向代理 Host 和镜像记录。不要用转发参数临时切站 |
| 登录成功但不能入桌 | 核对服务器、玩家角色、授权和排除区域、父子关系及实际频道访问权 |
| 能看页面但无法联机 | 核对 `/socket.io/` 使用 WebSocket，代理透传 Upgrade，未被缓存或超时。不要公开内部健康端口 |
| 停机被拒绝 | 仍有房间、席位或待恢复状态。等待玩家离桌，检查后再维护，不直接删除席位 |
| 已有实例或迁移不符 | 停止切换，保留原卷和日志。查看[还原流程](DATABASE.md)并核对镜像与迁移摘要 |
