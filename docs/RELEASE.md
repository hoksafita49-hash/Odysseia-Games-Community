# 合并后的发布参考

**默认关闭。** 所有者单独确认前，保持仓库变量未设置、独立发布端未启用。公开仓库不包含生产身份、站点配置、部署凭据或已安装的发布服务。下文的代码可用于本地合成演练。真正接管站点前，还须完成构建机、生产适配、分支权限与隔离环境的验收。

## 从一次合并到一次切换

1. 官方功能分支和外部 Fork 的 PR 均在 GitHub 托管环境运行只读 CI。所有者本人根据审查报告及 `verify` 结果决定是否合并。以 GitHub 返回的实际合并提交为准。
2. `main` 的 `push` 再跑一次 CI。只有 [.github/workflows/release.yml](../.github/workflows/release.yml) 的来源条件全部成立，才会运行 `request` 作业。它只登记申请，不检出代码、不读取缓存或产物、没有写权限，也不联网通知生产。
3. 已单独启用的受控发布端通过 GitHub REST 读取当前申请和合并记录。它要求当前 `main`、合并 SHA、合并后的 CI 和申请指向同一提交。通过后才在独立构建机按提交重建。
4. 发布端检查运行包和网页，准备新的版本目录，核对私有配置。没有在局时才冻结写入、备份并在隔离库试恢复。切换前再次核对 GitHub 记录。新版本健康才恢复入口，否则在写入仍冻结时切回旧版本。

### 先做离线演练

在仓库根目录用 Python 3.12 或更新版本运行。仅需标准库，不需要 GitHub 凭据、数据库服务、容器或网络。

```sh
python3 -B -m unittest discover -s deploy/publish -p '*_test.py' -v
```

[演练适配](../deploy/publish/rehearsal.py)使用合成仓库与工作流响应、本仓库锁文件、六份迁移和现有 [Linux 打包器](../deploy/community/vps/production/release.py) 生成的样本。演练会实际创建临时数据库、备份到另一个文件、恢复到第三个文件并核对内容，还会写入和切换临时版本指针。GitHub、构建机、进程启停、流量、对局和生产健康状态均由本地替身提供。演练成功不能证明 PostgreSQL、Discord、真实 Actions 或生产切换可用。

### 单次核验到交接边界

[一次性命令](../deploy/publish/dry_run.py)运行到产物核验为止。用本仓库的合成样本可直接运行第一条命令。第二条还会新建一个示例目录，已存在时拒绝覆盖。把输出的 `packet` 值记为 `SAMPLE_SHA256`，可用第三条在样本有效期内重放。

```sh
python3 -I -B deploy/publish/dry_run.py --example
python3 -I -B deploy/publish/dry_run.py --example --save-example ../release-demo
python3 -I -B deploy/publish/dry_run.py --packet ../release-demo/sample.json \
  --sha256 "$SAMPLE_SHA256" --bundle ../release-demo/sample.tar
```

处理独立批准的输入时，从受控副本运行下列两条命令之一。已有经核准的构建回执和外包时使用 `--bundle`。在隔离 Linux 构建机上已有经核准的源码归档、rootless Podman 和本地固定镜像时使用 `--source`。源码选项会先按 Git 树逐文件核对路径、对象、权限和归档提交，再复用下文的禁网构建和同一套产物检查。不下载镜像，不访问 GitHub，不保留新的构建产物。合成示例只演示外包核验。

```sh
python3 -I -B deploy/publish/dry_run.py --packet "$APPROVED_INPUT" \
  --sha256 "$APPROVED_SHA256" --bundle "$BUNDLE"
python3 -I -B deploy/publish/dry_run.py --packet "$APPROVED_INPUT" \
  --sha256 "$APPROVED_SHA256" --source "$SOURCE_ARCHIVE"
```

输入是 UTF-8 JSON，文件上限 32 MiB。由独立受控端在仓库之外准备、复核并保管。生产接入仍需实现该采集和批准流程。只保存核验需要的字段，不含请求头、访问令牌、私有配置或玩家资料。除了合成演练，必须从独立可信渠道取得原文件的 64 位小写十六进制 SHA-256。临时对收到的文件自行算摘要无法证明来源。

| 输入字段 | 内容 |
| --- | --- |
| `format` | 固定为 `odysseia-offline-1` |
| `trust` | [Trust](../deploy/publish/gate.py) 字段，含独立核准的标识、工作流摘要、必要作业数组和启用时段。离线样本的启用值不会修改任何实际开关 |
| `reads` | 按 [Gate](../deploy/publish/gate.py) 和 [review](../deploy/publish/source.py) 需要的完整响应建立对象。键从 `/repos/` 之后的仓库全名开始，包含路径与原始查询参数，值为对应 JSON 数据。缺失时直接停止，不联网补取 |
| `ticket`、`previous` | [Ticket](../deploy/publish/gate.py) 全部字段及经核准的在服完整 SHA。按快照重新计算申请，拒绝相同或非后继版本 |
| `origin`、`image` | 公开 HTTPS 站点来源及含 `@sha256:` 摘要的本地镜像引用 |
| `source`、`archive` | `git archive --format=tar.gz` 原始归档的 SHA-256 及准确外包的 SHA-256。重建模式要求 `archive` 为 JSON 的 `null`，核验后输出本次外包摘要 |

结果为一行 JSON。退出码 0 对应 `checked` 或纯说明变更的 `skipped`，输入与核对失败返回 `rejected` 和非零退出码。每种结果均标记 `mode="dry-run"`、`deployed=false`。命令不接触在服指针、发布账本或私有适配，不证明主线仍在该提交或现场允许切换。实际发布须再次从官方接口取证，核对在服记录和当前负载，不能拿离线结果直接切换。

## 两道独立的开关

### 公开仓库只登记申请

启用前由所有者按[主线保护指南](GITHUB.md)核对 [GitHub 规则集](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)、协作者、应用、部署钥匙、旁路权限和自动合并设置。要求所有更新走 PR 和必要检查，保护 `main`，禁止直推、强推和删除。仅允许所有者账号合并，禁止自动合并、合并队列和未经所有者本人同意的合并。核对本人提交的 PR 可以按要求合入，外部贡献者只能通过 Fork 投稿。

仓库不配置生产密钥，不接入生产自托管 runner，不使用 `pull_request_target` 运行贡献代码。公开工作流不持有生产权限。合并人 ID 校验只能确认账号，不能证明实际操作者或所有者的同意。共用账号开发时，工具须先报告审查结果并等待本人明确同意，不能将账号校验当作合并授权。

| 仓库 Actions 变量 | 含义 |
| --- | --- |
| `RELEASE_REQUESTS` | 缺省关闭。单独批准后才允许为 `enabled` |
| `RELEASE_REPOSITORY` | 官方公开仓库的完整名称，保留大小写 |
| `RELEASE_REPOSITORY_ID` | 官方仓库的数字 ID |
| `RELEASE_OWNER_ID` | 仓库所属账号或组织的数字 ID |
| `RELEASE_MERGER_ID` | 经核定的所有者账号数字 ID |
| `RELEASE_CI_ID` | 经核定的 CI 工作流数字 ID |

数字变量填十进制，配置保留在各自的管理环境中。仓库变量只决定是否发出申请。改动变量不能替代独立发布端的信任配置。

### 独立发布端决定是否切换

将单独复核过的 [deploy/publish](../deploy/publish/) 工具安装在受控目录，和站点、构建目录、候选源码隔离。私有服务只导入这份固定工具。不得运行申请、PR 产物或新版本目录自带的发布脚本来替换它。工具更新单独验收。

- 用 [Trust](../deploy/publish/gate.py) 独立固定官方仓库全名、仓库 ID、归属 ID、合并人 ID、CI 和申请工作流的数字 ID。个人仓库的合并账号必须是仓库所有者账号。组织仓库要另行指定唯一的个人合并者。固定两个工作流文件在受信版本中的原始字节 SHA-256，修改任意工作流后需分别重新复核。禁止从待发版本自动更新摘要。
- `jobs` 至少包含 `verify`。按经过复核的 CI 配置列出所有必需作业的实际显示名称。所有返回的作业都必须成功，跳过、失败、重名的必要作业、缺项、分页未读完和错误来源均拒绝。PR 的必要检查由分支规则保障，发布端独立核对合并后精确 SHA 的 CI。
- 默认 `enabled=False` 且 `since=0`。所有者单独批准后，由受控端设置启用时间的 UTC Unix 秒数并启用。仅接受启用后合入且仍在有效期内的版本。参考有效期 `ttl` 为一天，上限七天。关闭后重新启用须重设起点，防止积压旧申请。停用正在进行的发布时让当前事务完成或人工核对，不能中途强杀。
- 只使用固定 GitHub API 主机。默认匿名只读，受 [GitHub API 请求限额](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) 约束。持续运行应由独立只读适配访问官方仓库，只申请读取 Actions、内容、元数据与 PR 的权限，禁止使用所有者写令牌。按请求额度退避，拒绝重定向、缺字段、超时和过期结果。不得在日志中记录凭据、原始响应或玩家资料。
- 由独立服务在检测到新的申请或待重试结果后调用一次 `publish.poll(directory, gate, worker, host, origin, image)`。其中 `gate` 使用固定的 `Gate(trust, read)`，`worker` 是受保护的构建通道，`host` 是下表的站点适配。由部署者另行接入唤醒、限流与告警。即使使用外部通知，也只能唤醒复查，不接受其附带的提交、产物或命令。

## 官方记录如何核对

[GitHub 的触发事件说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)指出，`workflow_run` 会在不同结论下触发，执行时的默认分支可能已经前进，且下游工作流可能有额外权限。因此申请端显式设置空权限，同时比较上游 SHA 和默认分支 SHA。申请工作流的运行名称包含上游运行编号和尝试次数，作业名固定为 `request`，便于发布端定位。参见 [运行名称](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#run-name) 和 [Actions 安全参考](https://docs.github.com/en/actions/reference/security/secure-use)。

| 受控端查验 | 拒绝示例 |
| --- | --- |
| 仓库、归属与受保护的当前 `main`，再查[提交关联的 PR](https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit)及 [PR 详情](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request) | 普通直推、无唯一关联、草稿、未合并、自动合并、基线错误、合并者不符或过期 |
| 取[工作流运行记录](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow)与[本次尝试的作业](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt)，核对工作流 ID、名称、路径、事件、官方来源、SHA、成功结论及申请名 | PR 检查冒充合并检查、Fork 工作流、伪造同名检查、旧尝试、重跑申请、申请作业跳过 |
| 对照在服 SHA 先查祖先关系，再比对两份[完整递归 Git 树](https://docs.github.com/en/rest/git/trees#get-a-tree) | 非后继版本、树截断、未核准的锁文件或迁移变化 |

允许外部 Fork 提交贡献。只有经所有者合并后，官方仓库在 `main` 上产生的运行才有申请资格。发布范围从实际在服版本累计计算，避免上一版延后时，新文档合并把尚未发布的代码一并跳过。GitHub [比较提交接口](https://docs.github.com/en/rest/commits/commits#compare-two-commits) 的文件列表有数量上限，因此仅取该接口的祖先关系。

纯说明文档（根目录 README、贡献、报告、署名、变更记录和开发约定）、Issue 与 PR 模板、`docs/` 下的 Markdown 和少量可判定的 JS、TS 文件头普通单行说明可以跳过。指令、模板字符串、行内注释、权限变化或无法可靠判断的内容照常处理。说明文件如果将来成为运行输入，应同步修改 [source.py](../deploy/publish/source.py) 的范围。

## 隔离构建和产物交接

[builder.build](../deploy/publish/builder.py) 在专用 Linux 构建机执行。站点不运行构建任务。该机不得持有生产网络访问权、运行密钥、私有配置、部署钥匙或 GitHub 写权限。受控端和构建机使用独立认证通道传递 `Ticket` 与 `Build`，拒收浏览器、上游工作流及临时文件服务器提供的包。传输适配必须核实工作机身份和本次请求。摘要用于检测错配，单独一个摘要无法证明发送者身份。

1. 构建机只从官方公开仓库按完整 SHA 获取 Git 对象，校验树号，生成归档。准备经复核的本地镜像并固定镜像摘要。参考[构建机镜像](../deploy/publish/Builder.Dockerfile)，在已审核的干净树上使用 `podman build -f deploy/publish/Builder.Dockerfile -t localhost/og-builder:reviewed .`。让镜像内的打包器使用 Node.js 24.24.0、pnpm 12.30.1、Python 3.11 或更新版、GNU tar、常用 Linux 工具、匹配锁文件的只读 pnpm 仓 `/opt/store`、离线元数据 `/opt/pnpm-cache` 和受信的 `/opt/release.py`。联网预取后固定经审核的本地镜像摘要，不能仅用标签或在发布时从待部署提交临时替换打包器。发布端自身仍使用 Python 3.12 或更新版。使用普通用户运行 rootless Podman，给临时目录设置磁盘上限。
2. 容器禁网、根目录只读、不挂载宿主路径，使用临时工作区。离线冻结安装后执行 `pnpm build`、`pnpm build:six-web`。除工具环境外，只传入已选的公开站点地址 `ODYSSEIA_ORIGIN`、本提交的源码地址 `ODYSSEIA_SOURCE_URL` 和完整 SHA `ODYSSEIA_REVISION`。私有授权和运行凭据不得出现在构建机。
3. 返回值绑定申请、仓库、SHA、源码树、CI 尝试、镜像、站点、源码摘要与包摘要。外包仅含 `runtime.tar.gz` 和 `client.tar.gz`。运行件由受信打包器生成，网页只取 `apps/web/.cache/six-client/dist`。[package.py](../deploy/publish/package.py) 在内存中复核运行件清单、链接、摘要和入口。首页直接加载的主脚本必须包含获准的站点地址和指向本次提交的源码地址，其他分片中的旧地址不能替代。运行包的 `LICENSE`、`docs/licenses/server.txt` 和网页的 `THIRD_PARTY_NOTICES.txt` 均为必需。发布端从核准提交独立读取原文，按字节比对 SHA-256，网页声明对应 `docs/licenses/browser.txt`。缺失、空白或内容不符时拒绝加载站点配置。安装器必须按受信清单独立安全展开，不直接解压到在服目录。
4. 当前仅接收六款 `007`，历史为 `001–005` 加 `007`。变更依赖、结构或迁移需先验证旧版兼容性和恢复，再另行批准。此流程不运行数据库升级，不对已有生产目录执行 `git pull`。

## 从登记接到 systemd 和 Worker 还缺哪些步骤

申请工作流只产生 Actions 记录。此处的切换目标是 Linux 用户级 systemd 服务和独立 Worker。下列事项全部完成并经单独确认后，才可以开启自动发布。

1. **受控端和构建机。** 安装独立核定的发布工具、只读 GitHub 适配及受保护的构建通道，接入调度、限流、报警和人工维护互斥。先在非生产环境实际核对 CI、申请标题、执行者、作业结果、重跑及分支保护。审批依据与构建回执独立保管。
2. **版本和配置。** 将重新核对过的运行包安全展开至新的只读版本目录。用户服务 [游戏进程](../deploy/community/vps/production/odysseia-production.service) 与 [Bot 网关](../deploy/community/vps/odysseia-bot.service) 共用 `production/current`。须由私有适配在同一文件系统原子切换该链接，并同步经核定的 `deployment.json`。两个单元通过 `LoadCredential` 分别取得所需输入。保留原目录、原配置绑定和原链接。发布端的 `CURRENT` 只是事务记录，不会改变 systemd。
3. **网页和 Worker。** 为本提交准备单独的 [站点 Worker](../deploy/community/site-worker.mjs) 与 `ASSETS` 版本，保持旧页面仍需的带摘要静态资源可读。核对 [入口](../deploy/community/pages/_worker.js) 的站点来源、回调和 WebSocket 路径，将 `INTERNAL` 对应到正确的[内部 Worker](../deploy/community/origin.js) 和私有 `GAME` 绑定。示例域名、空路由与测试绑定不能作为正式配置。还需接入独立的受限发布身份、静态文件核验、版本切换和旧版本恢复。受控端应登记网页版本与服务端 SHA 的对应关系。
4. **在局和备份。** 由服务端、Bot、Worker 共同阻止新桌或入座，已有席位可继续及重连。不要用直接关站来等待排空。复查权威房间、保留席和在途写入，空闲后才冻结。接入 [PostgreSQL 备份与恢复](../deploy/community/vps/production/backup.py) 和区域状态备份，核对迁移、备份与独立试恢复结果。在此期间不升级旧库，不删除数据卷。
5. **切换和回退。** 在外部流量仍冻结时，按同一版本切换运行链接、配置和 Worker。确认 API 就绪、Gateway 与套接字、存储、私有转发、网页源码与声明、登录及断线恢复，再恢复入口。仅有[本机巡检](../deploy/community/vps/production/health.py)不能证明外部 Worker、登录或在局恢复正常。若切换失败，先恢复原链接、原配置和原 Worker，再复核旧版健康。重启或回执不明时对照日志、在服进程和远端实际版本，避免重复切换。

[单机 Compose](../deploy/selfhost/compose.yaml) 是独立的自托管方式。它使用镜像和独立的维护记录。不要把它的 `upgrade`、`up` 或 `rollback` 直接接到此处的站点适配，也不要让两套工具同时写一个服务。

### Linux 游戏服务账号

默认账号为 `game-runner`，无需额外配置。若现有站点使用其他专用账号，仅在 `odysseia-production.service` 的用户级覆盖配置中增加以下内容。

```ini
[Service]
LoadCredential=serviceUser:%h/odysseia/production/config/serviceUser
```

凭据源文件由服务账号持有，权限设为 `0600`，只写一行实际用户名。使用小写字母开头，后续可含小写字母、数字、下划线和连字符，总长不超过 32 个字符，禁止使用 `root`。入口核对当前系统账号、`/home/用户名` 和 `current` 解析后的发行路径。此选项只适用于 Linux 游戏服务启动入口，配套运维工具和 Compose 部署仍按默认账号运行。

## 站点适配和故障处理

[publish.py](../deploy/publish/publish.py) 要求本机只有一个受控发布者。使用发布者独占的本地目录，Linux 权限为 `0700`。首次接管前另行核准当前健康版本，将其完整 SHA 记录到 `CURRENT`，保留其版本目录和静态资源。不能用未知基线直接初始化。私有适配由站点维护者实现，所有调用均须设置超时。只有明确成功才返回 `True`。

| 站点适配方法 | 必须保证的行为 |
| --- | --- |
| `health()`、`schema()` | 返回当前版本 `sha` 与 `server/bot/web/auth/storage/rooms` 六项布尔状态。只读确认实际库、身份、迁移和约束，返回匹配的规范迁移摘要 |
| `prepare(sha, files, env)` | 只在新版本目录安装已核验的两份归档。把公开三变量转成受保护文件，由站点单独加载私有授权和凭据。校验服务端、Bot、网页和回调一致。保留旧版，重复准备同版不得覆盖在服文件 |
| `active_games()`、`hold(previous)` | 读取权威在局数。阻止开新局后再查一次。已有对局、重连与原席恢复不能被中断 |
| `freeze(previous)` | 仅在无在局时阻止新写入，等待在途操作完成。冻结覆盖整个备份、切换和回滚期 |
| `backup(previous)`、`restore_probe(previous, backup_id)` | 生成独立受保护备份并返回引用。核对摘要后在全新隔离库恢复，核对结构、约束和业务数据。可参考现有 [PostgreSQL 备份实现](../deploy/community/vps/production/backup.py)，须先适配本站并实测 |
| `activate(sha)` | 按已原子替换的 `CURRENT` 选择对应完整版本，同步切换服务端、Bot 与网页，继续保持冻结。失败时同一方法激活旧版 |
| `resume(sha)` | 确认在服版本和入口一致后，恢复流量和写入。回执不明时转人工核对，避免回退已经接收新写入的服务 |

单机写锁拒绝并发运行。独立的 `history.sqlite` 首次登记受信仓库与在服基线，再记录时间、提交、PR、CI、尝试、申请、包摘要、阶段与结果，不存储响应、私有配置和玩家资料。以后每次对比最近成功记录与 `CURRENT`，不一致则停止自动操作。仅在受控环境内保留。没有启用时返回 `disabled`，锁已占用时返回 `busy`。

- `published`、`skipped`、`duplicate` 表示已切换、无需更新或已处理。成功、跳过及已回滚的 SHA 不重复切换。
- `deferred` 表示仍有在局，保持旧版，稍后重新查当前申请。禁止为发布强制结束对局。
- `rejected` 表示条件不成立或前置失败。核对失败阶段后再查最新状态，不盲目复用旧包。API 或构建故障应退避。
- `rolled_back` 表示冻结期间已恢复旧版本并通过健康检查。修复后提交新 PR，不自动把备份回灌到原库。
- `manual` 或遗留 `pending` 表示状态未确认。保持自动切换停止，由所有者核对实际进程、指针、在局、写入、备份与健康状态。保存原记录，独立核准恢复基线后才能重新接管。

启用前至少在隔离主机完成真实 Actions、构建通道、干净安装、权限撤销、重复申请、在局延期、PostgreSQL 恢复、重启与失败回滚演练。确认旧版在线页面仍能取到旧资源，核对源码入口和使用许可。未经所有者另行确认，不安装生产轮询、不登记生产凭据、不切换服务。
