# 现场采集与网络重测

[接入指南](guide.zh-CN.md) · [多房间与补传验收](capacity.zh-CN.md) · [English](replay.md)

观测台负责保存客户侧与 SFU 证据，配套的 `lk-network-lab` 根据现场生成可编辑的网络条件。点击「开始实验」之后，实验室会创建单独的测试会议，使用合成视频测量重连、画面中断和重传。

[QA 入口](qa.zh-CN.md)还支持把单人现场施加到已经验证的测试席位。管理员可在「操作记录」查看实际施加时间、阻断和丢失数，到期后向其他授权会话重放同一条件。批量入会和内核拓扑使用配套工程 `lk-network-lab` 的管理台。

## 先用已有数据

1. 在[观测台](http://192.168.3.147:8790/)按问题发生时间查询会议，点选参与者 SID。断网补传保留原始发生时间，晚到的记录需要在原窗口回看。
2. 选择最近异常、具体故障时间或窗口末尾。时长可选 15、30、60、90、180、300 秒，默认前 60 秒、后 30 秒，受查询范围限制。
3. 点击「导出网络现场」保存脱敏 JSON，或点「在实验室重测」进入[实验室](http://192.168.3.147:8790/lab/)。直接跳转通过同源 `sessionStorage` 传递数据，接收成功后清除暂存项。
4. 先检查现场采样覆盖、重连事件和时间线，再决定是否尝试估计带宽、短时中断和切换网络。没有采样的时段默认保持无附加损伤。点击「开始实验」，可在报告中对照重连、最长帧间隔、NACK 和重传字节。

历史客户端即使没有启用高频采样，也可使用普通客户端或 SFU 的有效样本。只有单条重连事件时，无法确定丢包、带宽或断网时长。原始的观测 JSONL 与 LiveKit JSON 日志，请在保存日志的机器上用配套工程的 `lab derive -logs` 转换，避免上传完整日志。

## 开启可选的故障前后采样

按[客户端接入步骤](guide.zh-CN.md)构建并安装 `bin/lk-media-observer-client-1.5.0.tgz`。把 `recorder` 添加到原有 `observeRoom` 配置中。`delivery` 沿用应用自己的令牌请求与离线存储。

```ts
const watcher = observeRoom(room, {
  ...delivery,
  joinId: opaqueJoinId,
  recorder: { intervalMs: 500, beforeMs: 60000, afterMs: 30000, maxTracks: 2 },
})

// Call from the support action before leaving the room.
watcher.capture()
await watcher.persist()
await watcher.flush()
```

默认每秒检查 2 条轨，优先选择活跃视频。采样周期可调至 250–2,000 毫秒，最多 4 条轨。默认保存故障前 60 秒和后 30 秒，可分别设置至 120 和 60 秒。内存最多保留 1,024 条增量，多层编码可能提前占满。额外的 `getStats` 调用会产生开销，建议先对需要诊断的会话启用。

- 自动触发条件包括重连、质量差或丢失、明确离线、已知网络类型切换、ICE 失败或断开、ObserveRTC 异常和非主动离会。RTT 达 350 毫秒、单窗新增冻结达 500 毫秒，或丢失至少 2 包且达到本窗包数增量的 5%，也会触发采样保存。
- 多次触发会延长后续采样时间，之前已写入的部分不会重复加入。`networkTrace` 使用独立计数器，高频样本不计入普通流量报表。
- 触发前的缓存只在内存中，应用被系统强制结束时可能丢失。触发后进入原有离线队列。Web 启用 `offline.namespace` 后使用 IndexedDB。RN 还需提供 `asyncStorageQueue(AsyncStorage)`。建议进入后台前调用 `await watcher.persist()`，网络恢复时调用 `await watcher.flush()`，重新登录后可调用 `replayPending`。
- RN 应用把真实的网络变化通过 `watcher.context("network", type)` 传入，使用 `wifi`、`cellular`、`none`。浏览器仅在支持网络类型时自动记录。采集 SDK 不能绕过系统的后台运行限制，RN 的生命周期与存储表现仍需在目标真机验证。

## 接口和部署

`GET /api/replay?room=RM_x&peer=PA_x&from=1700000000000&to=1700000090000` 沿用报表权限，时间使用 Unix 毫秒，范围含起点、不含终点。会关联同一次入会期间发生变化的客户端 SID。导出只保留相对时间、选定事件与数值，排除房间、参与者、轨道、入会和节点标识及自由文本。若返回 `partial=true` 或数据超过 12,000 条，需要缩小窗口。时钟偏差是根据 HTTP 响应估算的参考值，未强制改写时间。导出仍包含诊断信息，请按内部规范保存。

现有可信工作站部署可在采集器设置 `OBSERVER_LAB=http://127.0.0.1:18791`，实验服务的 `-public-host` 配成与观测台相同的 IP 和端口。代理会检查工作站 IP 和 Host，并移除 Cookie 和 Authorization。配套实验室的用户安装脚本会自动创建该服务配置，无需改动现有密钥或 ClickHouse 表结构。
