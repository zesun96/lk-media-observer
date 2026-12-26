# LiveKit 会议观测选型与排查手册

[中文指南](guide.zh-CN.md) · [英文首页](../README.md)

2026-12-26 · 对照本地 LiveKit Server 1.13.5、livekit-client 2.21.0、lk 2.18.2。线上版本、部署形态、RN 依赖版本尚未确认。

## 选型结论

使用 LiveKit Cloud 时，先查 [Sessions API](https://docs.livekit.io/reference/api/projects/sessions/) 和控制台。用房间 SID 找到会话，查看 `subscribeBps` 峰值和 `bandwidthOut` 累计字节，按参与者会话筛选 `PARTICIPANT_RESUMED`，再查发布和订阅事件。详情页 API 首批最多 50 个参与者，几百人的会议要翻页。房间带宽曲线本身无法说明每个订阅者收了哪一层视频。

自建时，先把节点带宽、客户端体验和信令日志串起来。需要回答“哪个发布者的哪条轨，发给谁，产生了多少下行”时，再补 SFU 逐轨数据。下面按项目公开资料评估，未对第三方工具做部署或容量测试。

| 候选 | 适合解决的问题 | 接入边界 |
| --- | --- | --- |
| [Peermetrics](https://github.com/peermetrics/peermetrics) · [LiveKit 集成](https://github.com/peermetrics/sdk-js#livekit) | Web 首选试点。可自托管采集后端和看板，JS 侧传入 Room，查用户的丢包、抖动和连接异常 | 先验证本地 SDK 版本在重建连接后能否持续采集发布和订阅两侧。项目只明确列出 JS SDK，RN 兼容性待测。SFU 标签也需映射至实际节点 |
| [rtcStats](https://github.com/rtcstats/rtcstats) · [LiveKit](https://rtcstats.com/kb/integrations/livekit) · [RN](https://rtcstats.com/kb/integrations/react-native-webrtc) | 单次疑难问题。记录 PeerConnection 调用、ICE 变化及 getStats，服务端收集诊断文件 | 开源仓库覆盖采集和导入。Web 在首次创建连接前安装。RN 指南针对通用 react-native-webrtc，需在 LiveKit 的分支验证。建议按会话抽样，敏感字段先脱敏 |
| [ObserveRTC 客户端](https://github.com/ObserveRTC/client-monitor-js) · [observer-js](https://github.com/ObserveRTC/observer-js) | 自研实时诊断时复用码率、丢包、候选链路和通话状态计算 | 需要适配 LiveKit 的房间、参与者、轨道标识及历史存储 |
| [LiveKit 官方示例](https://github.com/livekit-examples/realtime-room-monitor) · [livekit-monitor](https://github.com/jossephus/livekit-monitor) | 前者实时查看房间状态和事件，后者可基于 Webhook 保留会话历史 | 旁观者看不到受影响用户本机的连接状态。旁观端若订阅媒体，还会增加会议流量 |
| [Grafana 15237](https://grafana.com/grafana/dashboards/15237-livekit-metrics/) | 复用节点指标面板 | 模板针对 Fly.io，需按实际标签修改查询。默认字节计数没有房间或轨道标签 |

## 单次重连怎么查

按一次用户主动入会生成随机 `joinId`，在 SDK 自动重连期间保持不变。每条事件记录 UTC 时间、递增序号、room SID、当时的 participant SID、平台与版本。完整重连可能更换 SID。同名房间可重复使用，跨会话查询请用 SID。把服务端接收时间也存下来，以识别设备时钟偏差和断网后补传。

| 观察到的证据 | 可以下的判断 | 还要核对 |
| --- | --- | --- |
| SignalReconnecting → Reconnected，期间活跃音轨收包和播放持续 | 信令恢复，未观察到媒体中断 | WebSocket 关闭原因、代理空闲超时、服务端连接记录 |
| Reconnecting 前后，原本活跃的多条轨同时停收，ICE 失败或候选对切换 | 媒体路径可能受影响 | Wi-Fi/蜂窝切换、TURN、RN 前后台。排除静音、主动暂停和不可见视频 |
| SDK 重建连接并重新发布，服务端出现新参与者会话 | 支持完整重连的判断 | 对齐旧新 SID、服务端主动触发原因和客户端重试日志 |
| 同一节点多个房间的用户同时异常 | 提高节点或共享网络故障的排查优先级 | 对比其他节点、同地区用户、负载均衡器及网络出口 |

**最小记录示例** 传入已连接的 Room 和本次入会的 joinId。只使用内存，最多保留 128 条，不发网络请求。调用方在入会成功后传入 `await room.getSid()`，销毁页面时调用 `stop()`。首连失败需另在 `room.connect()` 的异常处理处记录。

```js
import { RoomEvent } from 'livekit-client';

export function watchReconnect(room, roomSid, joinId) {
  const rows = [];
  let seq = 0;
  let start;
  const events = [
    RoomEvent.SignalReconnecting, RoomEvent.Reconnecting,
    RoomEvent.Reconnected, RoomEvent.Disconnected,
  ];
  const listeners = events.map(event => {
    const listener = reason => {
      const t = globalThis.performance?.now?.() ?? Date.now();
      const end = event === RoomEvent.Reconnected || event === RoomEvent.Disconnected;
      if (!end && start === undefined) start = t;
      rows.push({
        joinId, roomSid, participantSid: room.localParticipant.sid,
        seq: ++seq, at: Date.now(), event,
        reason: event === RoomEvent.Disconnected ? reason : undefined,
        recoveryAttemptMs: end && start !== undefined ? Math.round(t - start) : undefined,
      });
      if (rows.length > 128) rows.shift();
      if (end) start = undefined;
    };
    room.on(event, listener);
    return [event, listener];
  });
  return {
    snapshot: () => rows.slice(),
    stop: () => listeners.forEach(([event, fn]) => room.off(event, fn)),
  };
}
```

上述时长从 SDK 首次发出恢复事件算起。两个开始事件可属于同一轮恢复。Disconnected 也可能是主动退出。要判断用户实际卡了多久，另记最后一次和恢复后的首次有效收包、音频播放或视频解码。建议只对选定会话每 2 秒保留活跃轨的轻量摘要，环形缓冲前 60 秒和后 30 秒，恢复后通过独立 HTTPS 通道补传。不要上传 JWT、原始 SDP、IP、姓名或媒体内容。

Web 和 [LiveKit RN](https://github.com/livekit/client-sdk-react-native) 可先共享 Room 事件。RN 再补 AppState、网络类型、音频路由和后台计时器停顿。优先复用已有采样器，避免对数百条轨逐一高频调用 getStats。客户端累计计数按相邻采样做差，用实际时间间隔换算速率。更换连接、统计对象或计数回退时重新建基线。缺样单列，不能当成零流量。

### 本地排查入口

下方的源码链接按本地工作区布局编写。`client-sdk-js` 和 `others` 与 `lk-media-observer` 位于同一父目录，单独克隆本仓库时需要另行准备这些源码。

- [Room.ts](../../client-sdk-js/src/room/Room.ts) 的 Resuming、Resumed、Offline 和 handleRestarting 展示了事件路径。仅凭 Reconnecting 无法断定发生完整重连。[RTCEngine.ts](../../client-sdk-js/src/room/RTCEngine.ts) 区分发布、订阅和信令失败，重试也可能只有 RR_UNKNOWN。
- 在 [rtcservice.go](../../others/livekit-server/pkg/service/rtcservice.go) 的 debug 日志中找 `new client WS connected` 的 reconnectReason。在 [roommanager.go](../../others/livekit-server/pkg/service/roommanager.go) 查 `resuming RTC session` 和 `could not resume participant`。前者记录恢复尝试，成功后才进入 [ParticipantResumed](../../others/livekit-server/pkg/telemetry/events.go)。[常规 Webhook](https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/) 无法覆盖每次连接恢复。
- [LocalTrack](../../client-sdk-js/src/room/track/LocalTrack.ts) 和 [RemoteTrack](../../client-sdk-js/src/room/track/RemoteTrack.ts) 提供 getRTCStatsReport。平台缺少 sender/receiver.getStats 时可能返回 undefined。

## 几百人会议怎么拆流量

示例假设有 300 个接收端，每端接收 9 路 300 kbps 画廊视频和 1 路 1.5 Mbps 共享屏幕。视频下行约 1.26 Gbps，其中屏幕共享占 450 Mbps。若翻页后有 6 路旧视频仍以原码率转发给所有人，额外增加 540 Mbps。这里没有计入音频、重传、填充和协议开销。可通过翻页前后的实际收包和分辨率验证。[选择性订阅和自适应视频](https://docs.livekit.io/transport/media/subscribe/) 是优先检查项。

### 先看节点

本地版本用 `prometheus.port` 开启采集，旧的 `prometheus_port` 已标记弃用。保持采集端点在受控网络内。以下 PromQL 假设每节点抓取一次、抓取间隔不超过 15 秒。第一条按节点和发送类型看 Mbps，第二条看节点一小时累计下行 GB。

```promql
sum by (node_id, transmission) (rate(livekit_packet_bytes{direction="outgoing"}[1m])) * 8 / 1e6
```

```promql
sum by (node_id) (increase(livekit_packet_bytes{direction="outgoing"}[1h])) / 1e9
```

[packets.go](../../others/livekit-server/pkg/telemetry/prometheus/packets.go) 和 [stats.go](../../others/livekit-server/pkg/telemetry/stats.go) 显示下行 initial 包括主流和填充，retransmit 单列。上行重传已合并。信令和数据也可能走统计通道。对账时分开展示 SFU 统计、网卡出口、TURN 转发和云账单，避免跨层重复累加。

### 再定位房间、轨和订阅者

自建版 [AnalyticsService](../../others/livekit-server/pkg/telemetry/analyticsservice.go) 构造时未接通 stats/events 输出流，默认发送函数会直接返回。可在服务初始化时包装该接口，将统计和事件经有界队列异步导出，监控积压与丢弃。不要在 SFU 回调中同步写数据库。节点概况保留在 Prometheus，逐轨明细可放 ClickHouse 或已有分析库。

1. 用 [TrackPublished 和 TrackSubscribed](../../others/livekit-server/pkg/telemetry/events.go) 建立房间、轨道、发布者、来源和订阅者的对应关系。订阅事件受 shouldSendEvent 控制，用统计和定期快照补齐缺失。
2. [上行](../../others/livekit-server/pkg/rtc/mediatrack.go) 的 participant ID 指发布者，[下行](../../others/livekit-server/pkg/rtc/subscribedtrack.go) 指接收者。按 room SID、track SID、方向、参与者 SID、时间区间保存增量。单列数据和信令，媒体下行按 primaryBytes + retransmitBytes + paddingBytes 汇总，增量直接求和。避免把 layers 再加一次。
3. 按时间窗先排房间下行，再排轨道总下行、活跃接收人数、每接收端速率和重传占比，最后查单个接收端。人数增加、单路升层、重传上升会呈现不同形态。只有客户端数据时，同屏显示上报覆盖率，避免将样本总和当成全房间用量。
4. [StatsWorker](../../others/livekit-server/pkg/telemetry/statsworker.go) 由 [telemetryService](../../others/livekit-server/pkg/telemetry/telemetryservice.go) 默认每 30 秒刷新，合并后仅保留最高可用视频层的统计。若分析短峰值，考虑在 [TrackStats](../../others/livekit-server/pkg/telemetry/stats.go) 聚合前导出，底层[连接质量更新](../../others/livekit-server/pkg/sfu/connectionquality/connectionstats.go)默认约 5 秒。精确的切层时刻需要另记转发层变化。没有历史采集时，已有 debug 日志中的下行 `rtp stats` 可用于[轨道关闭时](../../others/livekit-server/pkg/sfu/downtrack.go)的事后核查，无法复原逐秒曲线。

## 试点验收

- 用 Web、RN iOS 和 RN Android 各验证一次信令恢复与完整重连。核对本地事件、服务端日志、是否实际断音、重连后能否继续采样，区分主动退出和故障退出。
- 在隔离的自建测试环境使用本地 [lk perf load-test](https://docs.livekit.io/reference/developer-tools/livekit-cli/perf/) 逐档增加订阅者。先做固定码率、固定订阅基线，再用真实页面翻页、开启屏幕共享。对比开启采集前后的客户端 CPU、SFU CPU、网络出口和采集缺失率。
- 用 300 个接收端、每端 10 条下行、每 5 秒一条逐轨记录估算，约 600 条记录/秒、216 万条/小时。实际还需加上音频、上行、事件和多房间并发。建议先保留低成本的全量事件，逐轨高频样本按问题会话开启。
