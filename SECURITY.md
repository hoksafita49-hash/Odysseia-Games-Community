# 私下报告安全问题

请勿在公开 Issue、PR、讨论区或共享截图中附上可识别玩家的数据、操作细节、令牌、Cookie、完整回调地址、登录链接或数据库内容。

1. 在你使用的软件源仓库打开 **Security → Advisories → Report a vulnerability**，将问题私下发送给维护者。详见 [GitHub 的私下报告说明](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/privately-reporting-a-security-vulnerability)。
2. 若此按钮不可见，请先通过该部署社区已有的私密联系渠道联系站点维护者。也可只请求仓库所有者开启私下报告，不要在公开页面描述问题。
3. 附提交 SHA、受影响的模块、预期与实际行为、影响范围和使用合成身份的最小复现。凭据意外暴露时立即由凭据所有者在服务商处处理，并检查访问记录。请勿将凭据发送给维护者。

当前维护范围是稳定主线及维护者明确标记的发行版本。维护者会私下复核、修复、回归并协调披露。请只在自己获准操作的隔离环境里验证。涉及玩家隐私时，优先限制数据传播。

部署者应在开放贡献前[启用私下报告](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/configuring-private-vulnerability-reporting-for-a-repository)，并按自己的托管平台提供可用的替代联系渠道。请把生产配置、备份和日志存放在源码树之外。
