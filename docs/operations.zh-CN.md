# 本机告警、采集质量与双路会议

## 第一阶段　发现服务故障

2026-12-29 在 .147 以用户服务启用了 Prometheus → Alertmanager → 本地记录器。仅回环地址可访问 19090、19093 和 19094。没有配置邮件、聊天机器人或外部 Webhook。受信控制台或有管理员凭据的请求能读取 `GET /api/notifications`。模拟数据视图不显示现场通知。展开「服务告警记录」查看最近 256 条状态变更。时间范围独立于当前会议。

- `LiveKitSFUDown` 记录连续一分钟抓取失败的实例。抓取失败也可能由网关和中继链路异常引起。
- `LiveKitTargetMissing` 比较最近一小时出现过的目标与当前目标，缺失两分钟后告警。历史窗口过期后此提示消失，需单独核对期望清单。
- `ObserverDown`、存储失败、客户端质量、重传比例、投递错误分别有独立规则。消息保存在 `state/notifications.json`，只保留允许的字段。相同告警重复提醒不重复记账，晚到重试不会覆盖已恢复状态。
- 本机整体掉电、Prometheus 停机、接收器同时离线时仍需独立监控。消息投递记录不等于当前在线状态。

### 复现部署

先按[安装说明](guide.zh-CN.md)设置用户服务。准备官方 Alertmanager 的 `alertmanager` 和 `amtool` 两个文件放入 `tools/` 并核对发布摘要。此环境使用上游 0.33.1。Ubuntu 拆分包依赖系统模板，单独复制程序无法读取模板。先保留原配置和程序，复核回环端口未被其他应用占用。

```sh
go build -trimpath -o bin/alertlog ./cmd/alertlog
bash deploy/install-alerts.sh
systemctl --user is-active lko-alertmanager lko-alertlog lko-prom
curl -fsS http://127.0.0.1:19090/api/v1/alertmanagers
```

在采集器环境中设置 `OBSERVER_NOTIFICATIONS_FILE=state/notifications.json`，工作目录为项目根，更新前端和采集器并在空闲时重启采集器。等 Prometheus 完成首次规则计算再运行 `python3 -I tests/notifications.py`，只用于本机接收器。脚本会写入一对名为 `ObserverLocalTest` 的告警。2026-12-29 实测触发与恢复均成功，匿名采集令牌无法读取告警，管理入口可以看到两条记录。

停用时移除该环境设置与 `deploy/alertmanagers/local.json`，让 Prometheus 重载，再停用 `lko-alertmanager` 与 `lko-alertlog`。保留历史文件。若要把告警发送到组织外部，需由管理员另行配置接收端和授权范围。

## 第二阶段　区分缺报和异常

JS 采集器默认在取得 SID 后、恢复、离开和约每 15 秒提交一次 `deliveryStatus`，上层定时器更慢时以定时器为准。可设置 `deliveryHealth: false` 停用。快照记录队列中等待提交的行数、明确丢弃的累计行数、存储错误、连续失败次数和最早待发记录年龄。计数属于本次上报器，进程重启后重新计算。自身无法上报时最后几份记录可能永远不会送达。

`/api/report?room=…` 的 `Delivery` 逐入会取丢弃和存储错误的最大累计值再汇总，其他指标取峰值。时间窗中的最高累计值可能包含窗口开始前的损失。按参与者筛选时会追踪同次入会更换的 SID。没有快照时不提供这些计数。最长快照间隔只能提示证据稀疏。结合 `Partial`、离线队列、服务端日志判断证据是否完整。

`/api/report` 的 `Rooms` 保留物理列表，另有 `Meetings` 描述新版 Mesh 双路测试中的关联关系。匹配同名保护房间与一次入会的相反路径标记，拒绝同侧、同名无标记或查询截断的推断。只把一次客户端授权计作一次入会，分别累计两路流量。原房间 SID 和查看链接保持有效。普通级联只有一个房间。真机、跨版本和历史缺报场景见[容量与补传验收](capacity.zh-CN.md)。
