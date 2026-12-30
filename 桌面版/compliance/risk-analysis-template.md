# 风险分析模板 / Security Risk Analysis Template

> 对应 HIPAA §164.308(a)(1)(ii)(A)。每个执业者（covered entity）必须自己做风险分析——软件无法代劳。这份模板按单人 / 小型执业 + 使用执业笔记的场景设计，照着填即可。建议每年复审一次，执业形态有重大变化时随时更新。
>
> *Required by HIPAA §164.308(a)(1)(ii)(A). Every covered entity must perform its own risk analysis — no software can do it for you. This template is shaped for a solo / small practice using Practice Notes. Review it at least annually and whenever your practice changes materially.*

## 0. 基本信息 / Practice information

| 项目 Item | 内容 Your entry |
| --- | --- |
| 执业名称 Practice name |  |
| 负责人 / 安全负责人 Name / security official |  |
| 分析日期 Date of this analysis |  |
| 上次分析日期 Previous analysis |  |
| 使用的系统 Systems in use | 执业笔记（桌面版）+ ________ |
| ePHI 存放位置 Where ePHI lives | 本机数据库（加密）/ 备份位于 ________ |

## 1. 资产清单 / Asset inventory

逐项列出所有接触 ePHI 的设备与介质：办公电脑、家用电脑、备份盘 / 云盘、纸质文件、手机（如用于查看日程）等。

| # | 资产 Asset | 含 ePHI? | 加密 Encryption | 负责人 Owner |
| --- | --- | --- | --- | --- |
| 1 |  |  |  |  |
| 2 |  |  |  |  |
| 3 |  |  |  |  |

## 2. 威胁与脆弱性 / Threats & vulnerabilities

对每类威胁写下你现实中的暴露面（示例已按本地单机场景填写，可增删）：

| 威胁 Threat | 典型情形 Scenario | 现有控制 Existing controls |
| --- | --- | --- |
| 设备丢失 / 被盗 | 笔记本遗失、入室盗窃 | 磁盘加密（BitLocker/FileVault）、执业笔记记录级加密、自动锁定 |
| 密码被猜中 | 弱密码、密码复用 | ≥12 位密码策略、登录递增锁定、密码不与其他服务复用 |
| 忘记密码锁死数据 | 唯一使用者忘记密码 | 恢复密钥离线保管于 ________ |
| 恶意软件 | 邮件附件、下载文件 | 系统更新、杀毒软件、不在本机打开不明附件 |
| 未授权人员接触 | 家人 / 同事使用同一台电脑 | 独立系统账户、自动锁定、使用后退出 |
| 数据丢失 | 硬盘损坏、误删 | 自动备份 + 独立备份于 ________、恢复演练日期 ________ |
| 导出文件外泄 | 交接包 / 导出经普通邮件发送 | 使用加密导出、只经加密渠道传递 |
| 火灾 / 水灾 | 纸质与电子介质同时损毁 | 异地备份于 ________ |

## 3. 风险评级与处置 / Risk rating & treatment

可能性与影响各取 低 / 中 / 高；风险等级 = 两者组合（任一为高即至少中高）。

| # | 风险 Risk | 可能性 Likelihood | 影响 Impact | 等级 Level | 处置措施 Treatment | 完成日期 Done by |
| --- | --- | --- | --- | --- | --- | --- |
| 1 |  |  |  |  |  |  |
| 2 |  |  |  |  |  |  |
| 3 |  |  |  |  |  |  |

## 4. 复审记录 / Review log

| 日期 Date | 复审人 Reviewer | 变更 Changes |
| --- | --- | --- |
|  |  |  |

---
本模板为执业笔记合规工具包的一部分，是起点文件而非法律意见；请结合所在州法律（例如德州 HB 300）与自身执业形态审阅修改。
*This template ships with the Practice Notes compliance toolkit. It is a starting document, not legal advice; adapt it to your state law (e.g., Texas HB 300) and your practice.*
