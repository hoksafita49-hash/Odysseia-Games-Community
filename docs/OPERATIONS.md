# 自托管维护、升级和回滚

[首次部署](DEPLOY.md) · [备份与恢复](DATABASE.md) · [项目首页](../README.md)

以下命令用于一套自托管实例。用原部署用户，在干净的 Git 工作目录根部执行[维护入口](../deploy/selfhost/manage.mjs)。保持 `OG_HOME` 指向该实例的仓外私有目录，切换源码目录时也要保持不变。每一步成功后再继续。不要在业务实例上运行测试清理命令、删除卷或手动修改运行记录。

## 查看状态

```sh
export OG_HOME="${OG_HOME:-$HOME/.config/odysseia-games}"
git status --porcelain
git rev-parse HEAD
node deploy/selfhost/manage.mjs status
```

首次安装若用了自选目录，请先设置对应的 `OG_HOME`。记录当前与上一版提交，核对正在维护的是哪套实例。Git 的 `HEAD` 是命令所在版本，`status` 显示上次成功切换的运行版本，两者可能不同。

- 运行中应看到 `db`、`cache`、`api`、`bot` 和 `web`。查看五项状态，并确认命令最终提示“运行容器版本与健康状态已核对”。它逐一核对三个应用容器的镜像和健康状态，外部代理、登录和真实游戏仍需另验。
- “服务已停止”指应用已停，数据库与缓存仍可运行。没有成功启动记录的新实例不能依赖 `status` 判定已部署。
- [版本记录](../deploy/selfhost/containers.mjs)保存每版镜像标识、授权、编排和建库脚本摘要。保留当前与上一版对应的本地镜像、私有目录及可取得的源码。不要把整个私有目录复制到另一台机器并同时启动。

## 空桌停机

先告知玩家维护时段，请大家结束对局、离开等待桌和结算桌。等待期间保持原入口可用，让玩家能够回席。当前命令只检查是否排空，不会替玩家离桌，也不会持续等待新一局结束。

```sh
node deploy/selfhost/manage.mjs stop &&
node deploy/selfhost/manage.mjs status
```

维护程序检查房间和席位，停止 Web 与 Bot 后再查一次，最后停止 API，确认 Bot 与 API 正常退出并复查在途写入。若发现房间或席位，停止切换。若在中途发现问题，程序会尝试恢复原服务。执行失败后先看 `status`，不要手删房间、抢停容器或改数据库。

需要停机备份时，此时执行 `node deploy/selfhost/manage.mjs backup`，保留编号并等待[隔离试恢复](DATABASE.md#复验已有归档)完成。再次启动同版请在与运行记录一致的干净提交上执行。

```sh
node deploy/selfhost/manage.mjs up &&
node deploy/selfhost/manage.mjs status
```

同版 `up` 复用已核实的镜像，启动时保留既有容器。它不会自动应用新角色、切换版本或强制重建异常服务。

## 变更开发者与角色

先确认运行提交与 `HEAD` 相同，再编辑私有目录中的 `settings.json`。这一步只维护 `developerId`、`playerRoleIds` 和 `managerRoleIds`。核实 Discord 身份和角色归属。若还要升级，请在构建下一版前完成本次授权变更。

```sh
node deploy/selfhost/manage.mjs check &&
node deploy/selfhost/manage.mjs configure &&
node deploy/selfhost/manage.mjs status
```

未变更时命令直接返回。实际变更需要空桌，会停止应用、备份及试恢复、保存新授权，再启动同版。核对新旧成员的准入和管理范围。未应用的本地角色修改不会替代正在使用的授权，仍可按已安装的记录备份或停机。

`configure` 不负责换站、换应用、换服务器、改端口、改源码地址或轮换凭据。实例编号、应用、Discord 服务器、站点与回环端口受绑定保护。需要迁移时先核对[恢复条件](DATABASE.md#在空实例恢复)，不要直接改绑定文件。

不要直接覆盖已部署实例的 `postgresAdmin`、`postgresPassword`、`redisPassword`、`sessionSecret` 或 `backupKey`。存储绑定记录会核对这五份文件的联合摘要，改动本机文件也不会同步更新已有数据库和缓存。归档恢复需要备份时的两份密钥，缺少任一份都不能靠重新初始化补回。

## 升级应用

### 1. 在原站运行时准备目标版本

先核对当前 `status`，记下原提交和源码目录。获取已审阅的目标提交，确认对应的完整源码可匿名访问。检查本次数据库、指令、配置及资源变动，确认上一版能继续使用更新后的数据。若不能兼容，应先单独演练迁移及恢复，不能只依赖应用回滚。

以下示例假设目标提交已在本地 Git 中，使用同一终端建立独立工作目录。用完整提交号替换 `TARGET`，目标路径须尚不存在。

```sh
OLD_DIR="$(pwd -P)"
TARGET='替换为完整的40位目标提交号'
NEXT_DIR="$HOME/odysseia-$TARGET"
test "${#TARGET}" -eq 40 &&
test "$(git rev-parse --verify "$TARGET^{commit}")" = "$TARGET" &&
git worktree add --detach "$NEXT_DIR" "$TARGET" &&
cd "$NEXT_DIR" &&
node deploy/selfhost/manage.mjs check &&
node deploy/selfhost/manage.mjs build
```

`build` 只从目标 Git 归档构建，或复用已核实的目标镜像。若已有同提交构建时的授权与现在不一致，先停止并核对版本记录。不要删除清单来绕过绑定检查。升级前另做一份[已验证备份](DATABASE.md#创建和保管备份)，确认磁盘可容纳自动备份和临时还原库。

### 2. 仅在 Discord 指令需要更新时注册

指令兼容时直接到下一步。若目标版需要登记指令，先在空桌时停原服务，再在**已构建的目标版目录**运行以下命令。第二条命令会访问 Discord 并可能修改指定服务器的指令，须确认应用和服务器无误。

```sh
node deploy/selfhost/manage.mjs stop &&
node deploy/selfhost/manage.mjs register
```

已运行的实例必须正常停机且无房无席，目标授权要与当前一致。遇到未知同名指令或无法兼容的选项，先查清差异，不批量覆盖。注册本身不会切换运行记录。指令一旦变更，应重新判断原版 Bot 是否仍可启动。

### 3. 切换并验收

在目标版目录执行。指令没有变化时，`upgrade` 自己执行空桌检查和停机。

```sh
node deploy/selfhost/manage.mjs upgrade &&
node deploy/selfhost/manage.mjs status
```

程序先核对两版镜像和授权。原应用停妥后，自动备份并试还原，校验目标数据库结构，按 API、Bot、Web 顺序启动并检查，最后更新运行记录。切换失败时，在确认无房无席等条件满足后，程序会尝试恢复原版。它不会自动从备份覆盖业务库。即使看到原版恢复提示，本次升级仍视为失败。

核对运行提交、宿主回环端口与 HTTPS 转发。匿名检查首页和邀请页，核实源码链接指向运行提交、第三方声明可读。用获准成员检查登录、选桌、准备、恢复和结算。若新版面板文案或横幅有变，确认授权后可显式执行以下命令。

```sh
node deploy/selfhost/manage.mjs refresh
```

`refresh` 会联系 Discord，只刷新已绑定且仍获准的常驻面板。已删除的消息不会自动补发。遇到未确认的发布结果，请保留原绑定和待处理占位，核对频道实际消息后再处理。

## 应用回滚

先看 `status` 中的上一版，核对其镜像、编排、数据库结构和 Discord 指令兼容性。仅在空桌时执行。若旧版确实需要重新登记指令，先正常停机，再到**上一版对应的干净目录**执行 `register`。按上文升级且未再切版时，`$OLD_DIR` 就是原目录。确认成功后，回到正在维护的版本目录执行回滚。无法兼容时不要强行登记。

```sh
node deploy/selfhost/manage.mjs rollback &&
node deploy/selfhost/manage.mjs status
```

回滚使用本机记录的上一版，保留当前生效的开发者和角色配置。它会备份并检查数据库，**不倒退数据库、不恢复旧凭据，也不撤销 Discord 端已做的操作**。核对回滚后的提交，再按升级验收步骤检查登录、面板和游戏。若需执行同版 `up` 或 `configure`，先回到与新运行记录一致的源码目录。

## 异常中断

| 现象 | 处理 |
| --- | --- |
| 仍有房间或席位 | 保持或恢复原服务，让玩家回席并正常离桌。若仍有记录，查明房间状态，不能靠清表推进 |
| 提示维护任务正在执行 | 核对同一私有目录下是否有其他维护进程。异常中断后先保留现场，确认实际容器、运行记录和数据状态，不直接删除 `maintenance.lock` |
| `switch-pending.json` 尚在 | 当前记录可能与实际容器不一致。保留原卷及备份，核对切换前后版本、实际镜像和有无新入座。不要重复升级或盲目回滚 |
| `restore-pending.json` 尚在 | 目标可能只恢复了一部分。保持入口关闭，按[空实例恢复](DATABASE.md#在空实例恢复)另建干净目标 |
| 校验镜像、端口、部署文件或迁移失败 | 保留对应版本的镜像和私有清单，核对实例、提交及实际回环映射。不要手改摘要、强制重建存储或删除卷 |

排查时只分享脱敏后的错误阶段、版本和服务状态。不要公开私有配置、备份、完整容器检查输出、玩家数据或带回调参数的地址。
