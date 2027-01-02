# 数据库、备份与恢复

[首次安装](DEPLOY.md) · [日常维护与回滚](OPERATIONS.md) · [项目首页](../README.md)

**全新开站用 `prepare`，恢复已有数据用 `restore`，两条路径二选一。** 恢复只写新的独立实例。已有站点要退回上一版应用，请先看[应用回滚](OPERATIONS.md#应用回滚)，不要用旧备份覆盖新数据。

## 存储范围

[自托管编排](../deploy/selfhost/compose.yaml)给每个实例建立独立卷。只通过仓库根目录的[维护入口](../deploy/selfhost/manage.mjs)管理它们，沿用首次安装时的部署用户和 `OG_HOME`。默认目录为 `$HOME/.config/odysseia-games`。

| 数据 | 位置 | 加密归档包含的内容 |
| --- | --- | --- |
| 账户、授权记录、房间、席位、事件及操作回执 | PostgreSQL 18 专库 `odysseia_production`，卷 `pgdata` | 业务库逻辑转储、迁移名称与摘要，不含数据库实例角色和口令 |
| Discord 区域和常驻面板 | 卷 `areas` | 当前应用和服务器的区域文件、面板绑定及尚未完成的补发占位。临时邀请、入口开关和写锁不恢复 |
| 游戏开放与冷却 | 同卷 `game-access.json` | 区域普通选择、强制禁止、服务器和区域冷却设置、尚未到期的发起冷却 |
| Discord 小游戏 | 同卷 `mystery.json` | 应用与服务器归属、招募、在局状态、战绩称号、昵称库、规则参数、昵称锁与禁言核对、待清消息和操作记录 |
| 缓存和本机进程通信 | Redis 卷 `rdata`、套接字卷 `backend` 与 `gateway` | 不包含。换机后不要假定临时邀请、缓存或旧连接仍然有效 |
| 部署资料 | 仓库外的私有目录 | 归档记录应用版本。配置、密钥、镜像、运行记录和源码要另行保留 |

六款共用[基础迁移 001 至 005](../packages/database/migrations/)及[席位迁移 007](../packages/database/party/007_private_seat.sql)。首次 `prepare` 应显示 `schema 007 OK, applied 6`，原版本复查应为 `applied 0`。不要补入 006、手改迁移记录、删表或把开发库当作目标库。[迁移器](../deploy/selfhost/migrate.mjs)拒绝不符合预期的结构或历史。

## 创建和保管备份

成功启动过的实例可执行以下命令。若需要数据库与区域配置来自同一个静止时段，先按[空桌停机](OPERATIONS.md#空桌停机)停止应用，再备份。在线备份先取数据库快照，再读区域、面板及小游戏文件，两者之间仍可能有变更。两个游戏文件按需写入，旧版备份可不含它们。在局存档可能含未公开操作和用户标识，切勿提交或粘贴到公开日志。

```sh
node deploy/selfhost/manage.mjs status
node deploy/selfhost/manage.mjs backup
```

归档写入私有目录的 `backups/<编号>.og`。记录输出中的 32 位小写十六进制编号、备份时间和当时的运行提交。**看到“已保存加密备份”后还要等到“隔离还原及区域配置检查通过”，并确认命令以 0 退出。** 若中途失败，保留文件和错误信息，先排查，不把该文件当作已验证备份。

- 将验证过的 `.og` 原名复制到另一处受保护的存储。归档绑定原编号、应用 ID、Discord 服务器 ID、站点 `origin` 和原实例的 `sessionSecret`。改名或改绑定都会影响恢复。
- 在与归档分开的受控位置保存对应的 `backupKey` 和 `sessionSecret`。前者用于打开归档，后者也用于读取数据库中已有的[受保护会话](../packages/auth/src/index.ts)。**恢复时两者都必须与备份时一致。** 不要将内容打印到终端、提交到仓库或附到工单。另存配置和原提交，确保能重新取得同一应用的有效凭据。
- [备份工具](../deploy/selfhost/backup.mjs)在内存中处理归档，单包上限 256 MiB。[区域文件](../deploy/selfhost/areas.mjs)含面板和小游戏，最多 4096 个，内容与序列化后的区域归档均须在 16 MiB 内。预留临时还原库和归档空间。接近上限时先安排独立的数据库归档及配套区域恢复演练，避免升级时因自动备份失败而停在维护流程。

## 复验已有归档

在已有运行记录、数据库仍在运行的原实例上，用实际编号替换下方值。不要传路径或 `.og` 扩展名。

```sh
BACKUP_ID='替换为备份编号'
node deploy/selfhost/manage.mjs drill "$BACKUP_ID"
```

`drill` 检查归档和区域记录，在同一 PostgreSQL 实例中新建随机命名的临时库，以单次事务导入，核对迁移记录、席位与房间关联，最后清理本次临时库。它不会写回业务库、发布面板或连接 Discord。它也不验证目标应用能否读出每一局快照。上线前仍要完成空实例演练。

## 在空实例恢复

### 1. 准备独立目标

使用[首次安装](DEPLOY.md)中的主机环境和干净 Git 克隆。优先检出备份时的应用提交，核实对应源码仍可公开获取。工具记录来源版本，但不会替你检出该版本。先关闭目标的外部入口。若在同机演练，选用未占用的回环端口。

以下为 Linux 示例，在仓库根目录、同一个终端中执行。将两个目录改成已装载的归档和密钥保管位置，填入对应编号。目标私有目录必须尚不存在。命令在新目录初始化成功后将两份尚未使用的初值移到受保护的子目录，再安置备份时的两份密钥。**整段一起执行。任何一步失败就停止，不要在已有实例中覆盖密钥。**

```sh
export OG_HOME="$HOME/.config/odysseia-restore"
ARCHIVE_DIR='/mnt/odysseia-archives'
KEY_DIR='/mnt/odysseia-keys'
BACKUP_ID='替换为备份编号'
(
  set -eu
  case "$BACKUP_ID" in *[!a-f0-9]*) exit 1 ;; esac
  test "${#BACKUP_ID}" -eq 32
  test ! -e "$OG_HOME"
  test -f "$ARCHIVE_DIR/$BACKUP_ID.og"
  test -f "$KEY_DIR/backupKey"
  test -f "$KEY_DIR/sessionSecret"
  node deploy/selfhost/manage.mjs init
  mkdir -m 700 "$OG_HOME/unused-initial"
  mv -- "$OG_HOME/backupKey" "$OG_HOME/sessionSecret" "$OG_HOME/unused-initial/"
  install -m 600 "$ARCHIVE_DIR/$BACKUP_ID.og" "$OG_HOME/backups/$BACKUP_ID.og"
  install -m 600 "$KEY_DIR/backupKey" "$OG_HOME/backupKey"
  install -m 600 "$KEY_DIR/sessionSecret" "$OG_HOME/sessionSecret"
)
```

按[部署配置](DEPLOY.md#2-配置你的社区)填写新目录的 `settings.json`、`clientSecret` 和 `botToken`。保持原应用、服务器及站点一致，逐项复核当前有效的角色。保留目标新生成的实例编号、数据库及缓存口令。不要复制原目录的 `active.json`、`binding.json`、`releases`、锁或待处理标记。

### 2. 先恢复，后决定是否接通

**此时不要执行 `prepare`、`register` 或 `up`。** 在上一步使用的同一终端执行。

```sh
node deploy/selfhost/manage.mjs check &&
node deploy/selfhost/manage.mjs restore "$BACKUP_ID"
```

`restore` 先拒绝已有运行记录的实例，并在构建镜像、绑定新实例或启动数据库前验证归档、应用、服务器、站点和配套密钥。若校验失败，先核对备份编号、来源和两份密钥。不要通过改写原站文件来排查。

通过预检后，工具构建所选版本并启动独立存储，再确认没有现存应用容器、区域文件或业务库中的公共模式对象。通过隔离试还原后，它写入 `restore-pending.json`，再导入目标库、恢复区域文件、校验迁移。成功时移除标记，提示“已恢复至新的独立卷，未启动游戏或机器人”。

只做演练时在此停下，保护好包含真实数据的副本。遇到非空目标、版本不符或 `restore-pending.json`，保留原件和失败现场，用另一个全新目录及空卷重试。不要删除标记来强行启动。

### 3. 正式接替原站

确认原写入者和原 Bot 已停止且不会自动回到服务中，核对从备份时刻到故障时刻之间可能缺失的数据。计划迁移应先在空桌停机后取最后一份备份。若仍有更新的原站数据，先核对再决定切换。

确认同一 Discord 应用的指令仍与目标版本一致。若需要重新登记，按[部署启动步骤](DEPLOY.md#4-启动)显式执行。已有匹配指令时直接在恢复目标执行。

```sh
node deploy/selfhost/manage.mjs up &&
node deploy/selfhost/manage.mjs status
```

检查服务器与区域授权、常驻面板绑定、登录、原席恢复和新桌开局。旧会话可能需要重新登录。核对各区域的游戏开关、强制禁止、冷却与战绩，检查未完昵称锁和禁言是否仍与 Discord 端相符。恢复本地存档不会撤销已发生的 Discord 操作。确认没有第二个写入者后再开放入口，并在新实例上生成一份已通过试还原的备份。
