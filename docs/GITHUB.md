# 由所有者控制主线

适用于个人账号持有的公共仓库。规则文件是供所有者审阅的模板，不会自行联系 GitHub 或改变仓库。分支保护、访问权和部署身份要分别检查。

## 写入者和贡献者

1. 个人仓库只给所有者账号保留官方仓库的写入与合并权限。外部贡献者一律通过自己的 Fork 提交 PR，不授予上游协作者写权限。参与评审不需要上游写权限。详见 [GitHub 个人仓库权限](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/permission-levels-for-a-personal-account-repository)。
2. 所有者可授权开发工具使用现有账号，在官方仓库的功能分支开发、提交和发起 PR。开发工具不得直接更新 `main`，不得修改保护规则来绕过 PR 或必要检查。
3. 审查完成后向所有者报告 PR 编号、提交 SHA、验证结果、风险和建议。未经所有者本人明确同意不得合并。GitHub 按账号记录操作，共用账号时无法通过账号 ID 区分本人操作和工具操作。
4. 核对协作者、[GitHub App](https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps)、OAuth 应用、部署密钥和工作流，防止其他人或自动任务取得上游写入、合并或绕过权限。
5. 关闭仓库自动合并，不设置合并队列、自动批准或代合并工作流。生产凭据留在独立受控环境。不要通过启用生产权限来解决 CI 故障。

## 主线规则

[main.ruleset.json](../deploy/github/main.ruleset.json) 以 GitHub.com 的 `refs/heads/main` 为唯一目标。可由所有者在仓库的 Settings → Rules → Rulesets 中按模板配置或导入。启用前在该仓库核对 Actions 的实际检查名和来源应用 ID。规则参考 [GitHub Rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) 及其 [REST 格式](https://docs.github.com/en/rest/repos/rules)。

| 规则 | 值 |
| --- | --- |
| 生效方式 | Active，绕过名单为空 |
| 分支 | 禁止删除和强制推送，所有变更要求 PR |
| CI | 要求与最新主线一起通过 `verify`，检查来源为 GitHub Actions，模板 ID `15368` |
| 审批 | 要求解决审查讨论。最低批准数 0，不要求代码所有者或最后推送者以外的人再批准 |
| 合并 | 由所有者本人决定，通过所有者账号执行。合并、变基或压缩以仓库启用的选项为准 |

最低批准数设为 0 便于唯一所有者提交自己的 PR。所有者仍应核对独立验收和审查意见。限制合并人依赖只有一个写入者，不能靠批准数实现。所有者能够修改仓库设置，需要保护账号并定期复核实际规则。

```sh
python3 -B deploy/github/rules.py
python3 -B -m unittest discover -s deploy/github -p '*_test.py'
```

生效后，以所有者身份从 [GitHub 规则 API](https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset) 导出包含绕过名单的**单条**规则到仓库外，再检查结构。缺少字段时应复核授权及导出的对象。

```sh
python3 -B deploy/github/rules.py --stdin < /private/main-ruleset.json
```

还需单独检查实际主线应用的所有规则、Actions 提供方、其他写入者及仓库层的自动合并选项。规则文件的单元测试不能代替真实仓库的权限试验。

## 接受外部 PR

- 按 [Actions 仓库设置](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) 将默认令牌设为只读，禁止创建或批准 PR。不要给 Fork 工作流发送写令牌或密钥。建议要求所有外部贡献者的工作流先经所有者同意运行。运行前核对工作流、依赖、安装脚本和测试命令的变化。
- [CI](../.github/workflows/ci.yml) 使用 GitHub 托管的临时 Linux 环境，只读检出，不持久化 Git 凭据。不得向公共 PR 接入生产执行器、持久数据库或站点配置。禁用不需要的第三方自动构建、评论触发和预览发布。
- `verify` 汇总必要作业。确认 PR 的实际 SHA、检查名、检查来源、工作流文件和每个子作业都正确。若 PR 会更改工作流或校验程序，须单独从已核准版本进行复核，不采信 PR 对自己的许可。
- 启用时核对实际写入者、规则及 CI 检查来源。通过所有者功能分支的 PR 核对本人可正常合入。对外部 Fork 验证其只能投稿，不能直接修改主线或自行合并。保留真实验证结果，勿在主线上试删分支或强推。
- [合并后的发布](RELEASE.md)独立启用。公有仓库不应存放生产部署身份。
