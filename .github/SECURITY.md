# Security and privacy policy / 安全与隐私规范

Do not post credentials, personal information, customer records, or vulnerability
details in public issues or pull requests. Use this repository's Security tab and
private vulnerability reporting when available. Otherwise, use GitHub's private
contact channels; do not assume public issues are confidential.

请勿在公开 issue 或 PR 中披露凭据、个人信息、客户数据或漏洞细节。
优先使用仓库 Security 页的私密漏洞报告；不可用时通过 GitHub 私密渠道联系维护者。

Keep tokens, environment files, private keys, recordings, local user paths,
browser profiles, session histories, and real customer fixtures out of source control.
Use environment variables and placeholder-only examples. A private repository is
not a secret manager. Rotate any exposed credential: deleting the current file
does not remove previous commits, releases, Actions logs, or existing clones.

凭据使用环境变量或密钥管理服务，示例仅保留占位符；私有仓库不等于密钥管理服务。
泄露凭据必须撤销或轮换，修改当前文件不能清除 Git 历史、发布包、日志或已有克隆。

## Fork scope / Fork 范围

This fork tracks [Chorus-AIDLC/Chorus](https://github.com/Chorus-AIDLC/Chorus). This policy applies to changes maintained in this fork; upstream code retains its original license and contribution process.

本规范仅补充此 fork 的维护流程，不变更上游版权、许可或贡献约定。
