# 政策模板包 / Policy Templates

> 对应 HIPAA §164.308 与 §164.316（政策、程序与文档留存）。以下六份短政策按单人 / 小型执业 + 执业笔记的实际机制编写，把「________」换成你的实际情况，删掉不适用的段落，签字存档。政策文本用你日常工作的语言写即可，关键是写下来的与实际做的一致。
>
> *Aligned with HIPAA §164.308 and §164.316 (policies, procedures and documentation retention). Six short policies written against how Practice Notes actually works. Replace the blanks, delete what does not apply, sign and file. What matters is that the written policy matches what you actually do.*

## 1. 访问控制政策 / Access Control Policy

- 每位使用者使用独立账户登录执业笔记，不共用账户、不共用密码。
- 角色分工：管理员账户仅用于账户管理与系统设置；日常记录使用本人账户。
- 新密码至少 12 位，不使用常见弱密码，不与其他任何服务复用。
- 无操作自动锁定设为 ________ 分钟（建议 ≤15）；离开电脑时手动锁定。
- 人员离职 / 合作结束时，管理员在当日停用其账户。
- 恢复密钥由账户本人离线保管于 ________；使用恢复密钥重置密码后，旧密钥作废，须重新生成并妥善保存新密钥。

*Each user signs in with an individual account; passwords are never shared. New passwords are at least 12 characters, are not common weak passwords, and are never reused elsewhere. Auto-lock is set to ____ minutes. Accounts are disabled the same day a working relationship ends. Recovery keys are kept offline by the account holder.*

## 2. 审计政策 / Audit Controls Policy

- 执业笔记的审计日志记录登录、锁定、查看档案、导出、打印、删除、备份与密码 / 恢复操作，日志带哈希链、只追加。
- 负责人每 ________（建议每月）抽查一次审计日志，并用「校验审计日志完整性」确认日志链完好。
- 发现异常条目（陌生时间登录、大量导出等）时，按事件响应政策处理。

*The audit log records sign-ins, locks, chart views, exports, printing, deletions, backups and credential changes, and is hash-chained and append-only. The security official reviews it every ____ and verifies its integrity; anomalies are handled under the incident response policy.*

## 3. 备份与恢复政策 / Backup & Disaster Recovery Policy

- 执业笔记每日首次登录自动备份；另于 ________（位置）保留一份独立备份，保留周期 ________（建议 ≥ 1 年）。
- 每 ________（建议每季度）做一次恢复演练：在测试环境恢复最近备份并确认可登录、数据完整，记录演练日期与结果。
- 备份文件与数据库同样含加密数据，但仍按 ePHI 对待：存放位置须有访问控制，不得放进无 BAA 的个人云盘。

*Automatic daily backups plus an independent backup kept at ____, retained for ____. A restore drill is performed every ____ and logged. Backups are treated as ePHI even though encrypted.*

## 4. 事件响应政策 / Incident Response Policy

- 发现疑似事件（设备丢失、异常登录、误发文件、勒索软件迹象）时：① 立即隔离（断网 / 停用账户 / 锁定工作台）；② 记录时间、经过与涉及的数据范围；③ 通知负责人 ________；④ 按 HIPAA 违规通知规则（§164.400 以下）评估是否需要通知个人与 HHS，德州执业者另按 HB 300 的时限评估。
- 误把来访者信息发给软件支持方时：立即联系对方删除，并记录在事件登记中。
- 事件登记表：日期 / 发现人 / 经过 / 涉及数据 / 处置 / 通知情况。

*On a suspected incident: isolate, document, notify the security official, and assess breach-notification duties under §164.400 ff. (and HB 300 timelines in Texas). Keep an incident register.*

## 5. 设备安全政策 / Device & Workforce Security Policy

- 存放 ePHI 的电脑必须开启磁盘加密（BitLocker / FileVault）、系统自动更新与锁屏（≤ ________ 分钟）。
- 不在公共网络上处理记录；不在个人邮箱 / 聊天工具里发送来访者信息。
- 新成员在接触系统前完成 HIPAA 基础培训（德州另加 HB 300 培训），培训记录留存。
- 支持求助时只提供版本号、操作步骤与已去标识的截图，绝不发送来访者信息。

*Devices holding ePHI run full-disk encryption, automatic OS updates and screen lock. No client information is sent through personal email or chat tools. Support requests contain only version numbers, steps and de-identified screenshots.*

## 6. 数据处置政策 / Disposal Policy

- 电子记录删除走执业笔记的两段删除：回收站确认后彻底删除，程序会安全覆写并擦除空闲空间。
- 设备报废 / 转售前：整盘加密擦除或物理销毁硬盘，并记录日期与执行人。
- 纸质文件以碎纸方式处置。

*Electronic records are permanently deleted through the app's two-stage deletion with secure overwrite and free-space erase. Retired devices are crypto-erased or physically destroyed, with the date and person recorded.*

---
签字 Signed：____________________ 日期 Date：____________

本模板为执业笔记合规工具包的一部分，是起点文件而非法律意见。
*Part of the Practice Notes compliance toolkit — a starting document, not legal advice.*
