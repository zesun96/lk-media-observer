# LiveKit Media Observer 中文指南

[中文首页](README.zh-CN.md) · [双路和三路保护会议与集群监控](playback.zh-CN.md) · [English](guide.md) · [选型与排查手册](RESEARCH.zh-CN.md) · [多房间容量与补传验收](capacity.zh-CN.md)

面向自建 LiveKit 的会议观测平台。Go 服务接收 SDK、SFU、Webhook 和日志数据，React + ECharts 提供会议回看、筛选、诊断和 JSON 导出。ClickHouse 保存明细，Prometheus 和 Grafana 提供指标与规则。适配过的版本为 LiveKit Server 1.13.5、JS 2.21.0、CLI 2.18.2。

## 工程结构

Go 后端使用一个模块。每个可执行程序在 `cmd/` 下有独立入口，服务端实现放在 `internal/`，Go 单元测试放在对应包内。以下命令都从包含 go.mod 的仓库根目录执行。

```text
lk-media-observer/
├── cmd/
│   ├── observer/       HTTP server and process lifecycle
│   ├── log-forward/    LiveKit JSON log forwarder
│   └── sfu-build/      Go overlay for the instrumented SFU
├── internal/
│   ├── config/         Environment, flags and startup checks
│   ├── httpapi/        Routes, authentication, ingestion and webhooks
│   ├── telemetry/      Event schema and validation
│   ├── store/          Local journal and ClickHouse
│   ├── report/         Traffic aggregation, timelines and alerts
│   └── demo/           Sample meetings
├── docs/               Guides and research notes
├── web/                React console and Vite configuration
├── sdk/                Web, React Native and C++ clients
├── tests/              Integration tests
├── deploy/             systemd, Prometheus and Grafana
├── go.mod
└── go.sum
```

本地快速启动演示环境，首次使用时先执行 `npm ci`。前端和 SDK 共用根目录的 npm 依赖。

```sh
npm run build
go run ./cmd/observer -demo
```

修改上报格式时从 [telemetry.Row](../internal/telemetry/row.go) 开始，核对 [ClickHouse 表结构](../internal/store/clickhouse.go) 和客户端字段。修改报表时从 [report.Analyze](../internal/report/analyze.go) 开始。存储查询的聚合字段单独定义在 [store.Record](../internal/store/store.go) 中。

## 本次部署

测试人员请使用独立的 [QA 测试入口](https://192.168.3.147:9443/)。[管理台](https://192.168.3.147:9443/admin)和 [QA 会议观测](https://192.168.3.147:9443/observer/) 仅向授权工作站和管理员开放。需要把应用接进这套测试环境时，见 [Web 与 RN 测试端](qa.zh-CN.md)。以下为原有观测服务的配置。

- [Windows 局域网入口](http://192.168.3.147:8790/) · [模拟 300 人会议](http://192.168.3.147:8790/#demo) · [浏览器实测回看](http://192.168.3.147:8790/?end=2026-12-26T21:16) · [CLI 实测回看](http://192.168.3.147:8790/?end=2026-12-26T20:57) · [Grafana](http://192.168.3.147:8790/grafana/d/lk-observer/livekit-observer)
- Linux 用户目录为 `~/lk-media-observer`。控制台 HTTP 绑定 192.168.3.147:8790，Go 按连接来源 IP 192.168.3.126 和 Host 精确放行，无须在 Windows 输入密钥。适用于当前可信局域网，IP 放行不具备用户身份认证能力，不应暴露公网。DHCP 地址变化时修改 state/observer.env 和 state/grafana.env 并重启相应服务。其他机器的浏览器、移动设备和 SFU 目前无法直接使用这个入口。
- 仅监听回环的端口为采集器 18790、ClickHouse 18123/19000、Prometheus 19090、Grafana 13000。Grafana 由控制台反向代理，只提供匿名 Viewer 权限。密钥在 Linux 的 `state/keys.env`，不要打印、提交或下发给客户端。通过 SSH 接入该目录的服务器进程可以读取上报密钥。需要接入其他设备时，另配 HTTPS 网关，仅对客户端转发带令牌的 POST /api/ingest，使用独立的服务端可信通道签发令牌。
- 使用 systemd 用户服务，已启用 linger。检查和管理命令如下。不要把包含密钥的配置或日志直接发到外部。

```bash
cd ~/lk-media-observer
systemctl --user status lko-{collector,ch,prom,grafana}
systemctl --user restart lko-collector
curl -fsS http://127.0.0.1:18790/healthz
curl -fsS http://127.0.0.1:19090/api/v1/targets
```

服务可用性与业务接入独立。下方的历史回看链接指向匿名测试会议，超过数据保留期后会显示为空。此次部署未替换业务 LiveKit 服务。控制台默认查看滚动的最近 1 小时，`?minutes=120` 切换到最近 2 小时。带 `from` 和 `until` 的回看链接固定起止时间，单次最长 24 小时。网络实验室使用独立测试 SFU，单次实验请在 `/lab/` 的「最近实验」中查看。模拟数据隔离于生产库。未配置业务 SFU 的抓取目标前，Grafana 对应面板显示 No data。
- 看板默认近一小时。先检查 SFU 抓取状态。已配置的每个目标应为 1，抓取失败时为 0。未配置和接入前的历史留空。健康空闲的节点可能人数与流量均为 0。速率至少需要两次采样。多路保护会连接多个节点，各节点人数按物理连接统计。拒收、写入失败和质量告警分开展示，质量告警不等于写入失败。

## 接入 LiveKit Server

1. 选择 bin/livekit-observed（Linux amd64）或 bin/livekit-observed.exe（Windows amd64）。构建工具通过临时 Go overlay 在 TrackStats 聚合前采集，并在 SendEvent 提取白名单字段，不改动原始源码、原始程序或信令协议。新进程需要沿用原服务的配置、密钥和网络设置。先在测试节点验证。两个环境变量缺一时不启用导出。
2. 同机启动示例见下。不要在命令行中直接写入密钥。跨主机请使用受控加密通道。默认使用 8192 条内存队列，每 500 ms 或 500 条批量发送，失败最多尝试三次。为每个 SFU 单独设置绝对路径 `OBSERVER_SPOOL_DIR` 可启用[磁盘补传和告警](operations.zh-CN.md)。强制退出仍可能损失尚未落盘的记录。
3. 可选 Webhook 通过官方库验签。将签名用的 LIVEKIT_API_KEY 与 LIVEKIT_API_SECRET 以环境文件格式写入权限 0600 的 state/livekit.env，重启 lko-collector。LiveKit 配置 webhook.api_key 和 webhook.urls 指向 http://127.0.0.1:18790/api/webhook。Webhook 和 SFU 事件同屏分来源保留，不应直接相加当作独立入会人数。
4. 在 LiveKit 中配置 prometheus.port。将 `[{"targets":["127.0.0.1:6789"]}]` 写入 `deploy/targets/livekit.json`，根据实际地址修改。Prometheus 会发现目标。抓取端点只放在受控网络中。规则文件 deploy/rules.yml 包含服务离线、写入失败、质量告警、下行重传比。未连接外部通知渠道。
5. 可选日志采集使用 `tail -F /path/to/livekit.json.log | bin/log-forward`。输入为每行一个 JSON 的 LiveKit 日志，读取 roomID、participantID、ts 和已识别事件，忽略其他行。仅能转发源日志实际记录的字段。Go 侧事件和指标采用尽力投递。

```bash
cd ~/lk-media-observer
source state/keys.env
export OBSERVER_INGEST_KEY
export OBSERVER_URL=http://127.0.0.1:18790
bin/livekit-observed --config /path/to/livekit.yaml
```

常规部署访问根路径查看真实数据。模拟会议仅通过 [/#demo](http://192.168.3.147:8790/#demo) 路由进入，地址栏去掉 `#demo` 即可回到真实数据。单独用 `-demo` 启动的进程只提供模拟记录。

## 参与者与发布者

控制台按参与者 SID 关联显示名，可以搜索昵称或 SID。同名参与者分开显示。轨道发布者根据发布事件、上行样本或明确的发布者 SID 关联。查询开始时间晚于入会时刻时，可从同一房间更早的事件读取名称和轨道关系，早期流量不会计入当前窗口。缺少依据的历史显示名和发布者留空。信令和数据统计没有媒体发布者。

显示名默认关闭。开启前请告知参与者，建议使用测试昵称，限制数据库、上报队列和查询接口的访问权限。

- 使用本版本构建采集版 SFU，在 SFU 设置 `OBSERVER_PARTICIPANT_NAMES=1`。如需从已签名的 Webhook 读入显示名，在采集器上设置同一选项。
- 客户端 1.5.0 起可独立设置 `observeRoom` 的 `includeParticipantName: true`，只随连接、重连成功及改名事件发送本人的显示名。不会用登录标识代替昵称。
- 房间报告接口通过 `PeerNames` 返回 SID 与昵称的映射。控制台导出的诊断 JSON 省略该映射。已有 ClickHouse 表启动时增加 `peerName` 列，不回填历史记录。

## Web 和 React Native

安装本仓库的 `bin/lk-media-observer-client-1.7.0.tgz`。如需弱网复测，可按[现场采集与网络重测](replay.zh-CN.md)开启可选的故障前后采样。应用已安装 livekit-client。RN 仍要按照 LiveKit 的方式注册 WebRTC 全局对象。每次主动入会新建 joinId，SDK 内部自动重连时复用。客户端不持有后台管理密钥。

```ts
import { observeRoom, replayPending } from '@lk-media-observer/client'
import { observeRTC } from '@lk-media-observer/client/observertc'
import { rtcStats } from '@lk-media-observer/client/rtcstats'

const delivery = {
  offline: {namespace: stableOpaqueAccountId}, // Keep this stable across logins for the same tenant and account.
  endpoint: observerBaseURL, // Clients only need POST /api/ingest.
  token: async (scope: import('@lk-media-observer/client').Scope) => {
    const response = await fetch('/backend/observer-token', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(scope),
    })
    if (!response.ok) throw Error('Observer token unavailable')
    return (await response.json()).token
  },
  onError: (error: unknown) => console.warn('Observer', String(error)),
}
// After login, replay pending records even if the user does not join a room.
void replayPending(delivery)

// Install before joining. The watcher also replays pending records on startup.
const watcher = observeRoom(room, {
  ...delivery,
  diagnostics: observeRTC, // Optional browser diagnostics.
  trace: rtcStats, // Enable tracing for selected browser sessions.
  joinId: opaqueJoinId, // Use a fresh opaque ID from the backend for each explicit join.
  platform: 'web', // Use 'ios' or 'android' on React Native.
  intervalMs: 5000, maxTracks: 16,
})
await room.connect(url, accessToken)

// Call this from the application's leave handler.
async function leaveRoom() {
  try {
    await room.disconnect()
  } finally {
    await watcher.stop()
  }
}
```

业务后端必须先校验当前用户对 room、peer、joinId 的所有权，再以 `Authorization: Bearer <OBSERVER_INGEST_KEY>` 向采集器 POST /api/token，JSON 请求如 `{"room":"RM_x","peer":"PA_y","joinId":"random-join-id"}`。只把返回的 token 和 expires 给客户端。令牌有效 2 小时，SDK 每小时或 SID 变化时刷新。客户端上报限定为该参与者的 client 来源。跨域直连需在采集器设置 OBSERVER_ORIGIN 等于具体页面来源。RN 的 fetch 需使用绝对地址及应用自身认证。

- 按轨轮询，默认每 5 秒最多 16 条，不含原始 SDP、IP、音视频内容。计数器回退重新建立基线。专用 [QA 适配器](qa.zh-CN.md)按测试批次记录签发票据后的入会尝试。
- C++ 使用 sdk/cpp/observer.hpp 和 nlohmann/json，将 RTCStatsSnapshot 转成上报数组。每次主动入会创建一个 Observer。Sample 返回 JSON 数组，Event 返回单个对象，调用方在自己的 HTTP 工作线程批量 POST /api/ingest 并附上 scoped token。切换 SID 调用 SetPeer。示例见 tests/cpp.cpp。
- 受信服务端可直接以 OBSERVER_INGEST_KEY POST /api/ingest。每批 1–1000 条、最大 2 MiB。数据结构见 [telemetry.Row](../internal/telemetry/row.go)。时间、RTT、抖动和持续时长均为毫秒。一个样本只表示一个方向在一个区间的字节增量，主流、重传、填充分开计数。不要将层明细再次累加。

### 首次连接失败，还没有房间 SID

客户端 1.6.0 起可选。先在业务后台增加一条授权分支，核对登录用户是否拥有这次有效的入会许可，补传时核对历史授权。每次显式入会生成全新、不含身份的 `joinId`，允许 8 至 96 位英文字母、数字、下划线和短横线。后台用采集密钥向 `POST /api/token` 发送 `{"purpose":"attempt","room":"","peer":"","joinId":"opaque-id"}`，只将返回的短期凭据交给客户端。该凭据只能上报这次尝试。正常入会后的媒体记录仍需核对房间与参与者 SID。

将上面的监听和连接代码换成以下片段。正常离会仍要调用 `watcher.stop()`。

```ts
const watcher = observeRoom(room, {
  ...delivery, joinId: opaqueJoinId, reportJoinAttempts: true,
})
try {
  await room.connect(url, accessToken)
} catch (error) {
  watcher.joinFailed('unknown')
  await watcher.stop()
  throw error
}
```

原因明确时可用 `timeout`、`authorization`、`offline`、`transport`。不要传入原始错误。收到两个 SID 后自动记录成功，未完成时主动停止记作取消。入口不可用时可配置可信的 `attemptEndpoint` 代报。离线重放仍须使用原采集地址、账号命名空间和可重新授权的历史入会关系。

在房间列表展开“入会尝试”，按结果筛选。只有开始或结果冲突时列为未确认。双路保护按两次连接统计，三路保护按三次连接统计。每种结果展示最近 50 条，失败尝试不会生成空房间。Chrome 验证命令为 `node tests/attempt.cjs`，构建产物在其他位置时用 `TEST_OBSERVER` 指向实际可执行文件。

## 弱网和离线补传

- 配置 `offline.namespace` 后 Web 使用 IndexedDB。省略 offline 时只在内存保留 1024 条。前缀由采集地址和账号命名空间组成，不能使用令牌、手机号或所有用户共用的常量。切换账号前停止旧 watcher。命名空间用于隔离正常读写，同源脚本仍能读取存储，设备上的记录未另行加密。
- 持久模式每个 watcher 默认 8192 条，可设置 `offline.capacity`，最大 50000 条。超限优先淘汰旧 `sample` 和 `networkTrace`，再淘汰旧事件。7 天是重放时限，加载和运行时清理过期记录，应用未打开时不会自行清理。以每 5 秒 16 条样本计算，8192 条约能保留 43 分钟，实际取决于轨道、分层和事件数量。
- 先异步写本地，再按原 room、peer、joinId 分组，每批最多 200 条。收到采集器 HTTP 204 后删除。超时和网络错误按采样节拍指数退避，退避最多约 60 秒，Web online 事件立即尝试。401 或 403 会刷新一次令牌。服务端指明无效记录时单独剔除。业务后端需能校验历史入会归属并签发旧会话上报令牌，不能直接信任客户端提交的 SID。
- 补传沿用原始 ID 和发生时间。查历史窗口时按问题发生时间定位。多标签页或确认丢失可能重发，ClickHouse 报表按键去重。Prometheus 接收计数按成功接收次数累加，可能包含重试。登录后 `replayPending` 只尝试一次，在尚未参会时可于网络恢复后再次调用。登录和入会紧邻时可只用 observeRoom 自动重放。
- RN 使用 `import { asyncStorageQueue } from '@lk-media-observer/client'`，设置 `offline: {namespace: stableOpaqueAccountId, store: asyncStorageQueue(AsyncStorage)}`。适配器要求 getAllKeys、multiGet、multiSet、multiRemove 接口。前后台切换调用 `watcher.context('appState', state)`，网络变化调用 `watcher.context('network', type)`，避免传入地址或设备名。用 NetInfo 恢复通知触发 `void watcher.flush()`，切后台时尽早调用 `void watcher.persist()`。已验证接口模拟，未在 RN 真机上验证。RN 可先省略两个 Web 诊断插件及其 import。
- `watcher.status()` 返回当前待发 pending、丢弃 dropped、存储错误 storageErrors、连续失败 failures、下次计划重试时间 retryAt。计数只反映当前实例。存储不可用时回退内存。入库前突然杀进程、站点数据被清除、超容量、一直无法授权或再未联网都可能缺样。缺样不能解释为零流量，需同时核对 SFU、Webhook 和服务端日志。

采集器 `/metrics` 的 `observer_pending_rows` 为已经通过校验、正在等待数据库写入完成的记录行数，覆盖这个采集器接收的全部会议。它不包含源设备或上游还没发出的缓冲。结合 `observer_rows_total` 和 `observer_storage_errors_total` 的增量排查写入积压。

## rtcStats 连接回看

[打开实际 Chrome 双端测试](http://192.168.3.147:8790/?end=2026-12-26T22:06&view=rtcstats)。会议 RM_RNanodmV8EbH，按北京时间查看。接收端模拟上报确认丢失和持续请求失败，未调用 stop 就关闭页面。重开后未再次入会，补传了 69 条，包含初次已写入但确认丢失的记录。

SDK 从 1.2.0 开始提供的可选入口使用 [rtcStats](https://github.com/rtcstats/rtcstats) 2.7.0（MIT）。在 room.connect 之前安装，按 joinId 和连接编号查看协商、ICE、状态变化、耗时和附近的网络与重连事件。事件时间线中的 rtcstats 链接可直接进入对应连接。报告导出为本平台的 JSON。

只保存白名单方法、状态、候选类型和协议等摘要。不会把原始 SDP、候选串、凭证、设备标签、异常文本或完整 getStats 发到采集器。未启用第三方上传和额外的周期性 getStats，rtcStats 仍在首次连接成功或失败时读取一次统计。首次启用后页面级 RTCPeerConnection 包装保留到刷新，stop 会解除房间绑定。绑定读取 JS 2.21.0 内部 PCTransport._pc，对 SDK 升级需重跑浏览器测试。初次绑定前每连接最多暂存 128 条，最多 64 个未绑定连接。未匹配到具体房间的记录不上传。

## ObserveRTC 诊断

[查看两端浏览器联调记录](http://192.168.3.147:8790/?end=2026-12-26T21:34&view=observertc)。固定时间按浏览器本地时区解析，测试机为北京时间。测试会话 RM_QK6eDqVxH3zs 使用合成视频，诊断结果来自实际 WebRTC 连接。数据按 ClickHouse 的 14 天保留期清理。

SDK 从 1.1.0 版本开始支持可选的 [ObserveRTC Client Monitor](https://github.com/ObserveRTC/client-monitor-js) 4.10.3（Apache-2.0）。Web 端已用 Chrome 和 Vite 验证，RN 在真机确认兼容性前可保留基础入口。插件依赖面向打包器的 ESM，未经打包的 Node 原生 ESM 不能解析此版本内部的无扩展名导入。

- SDK 将同一轮 getRTCStatsReport 结果按收发方向去重，交给 ClientMonitor 和 PeerConnectionMonitor。无需另建 PeerConnection 或修改 LiveKit，不上传 SDP、原始报告、候选地址、设备标签或检测器载荷。没有向第三方平台发送会议数据。
- 进入会议的 ObserveRTC 标签可查看参考分变化、ICE 路径事件、异常类型和恢复耗时。参考分为库默认算法的 0–5 分，非 MOS 实测。分数按一位小数变化上报，稳定时约每分钟一次。窗口最低分基于当前返回的事件。检测器只能分析采样覆盖的时段和轨道，未收到恢复事件不能认定故障持续存在。
- 每轮默认最多读取 16 条轨。超限时前 8 条用于连续检测，另 8 个名额轮询其余轨道的基础统计。单个名额时只轮询。轨道集合更换或重连后部分检测窗口会重建。按收发方向构造的统计视图并非实际 PeerConnection 数，应用应持续使用 SFU 视图做全房间流量归因。
- 事件类型为 observertcScore、observertcIssue、observertcResolved、observertcEvent。异常进入诊断线索和 Prometheus 告警计数。这些事件不参与流量求和。仅统计能从 WebRTC 报告中观察到的现象，初次连通之前的握手失败仍需配合应用日志。

## 界面语言与看板

首次打开默认英文。用页头的 **English / 简体中文** 切换，保留当前报告、筛选条件和时间范围。浏览器在当前站点用 `lk.ui.language` 保存选择。同一地址下的 `/lab/` 也会读取这个选择。可以直接打开[中文界面](http://192.168.3.147:8790/?lang=zh-CN)、[英文界面](http://192.168.3.147:8790/?lang=en)或[中文演示](http://192.168.3.147:8790/?lang=zh-CN#demo)。链接参数仅指定打开时的语言。真实房间名、用户填写的显示名、SID、原始日志与 API 数据保持原样。

控制台会打开对应语言的 Grafana 看板。[英文看板](http://192.168.3.147:8790/grafana/d/lk-observer/livekit-observer)和[中文看板](http://192.168.3.147:8790/grafana/d/lk-observer-zh/livekit-observer)使用相同的 8 组查询，点击看板中的语言链接可保留时间范围。Grafana 自带菜单的语言由 Grafana 管理。

## 查询和诊断

房间列表中的 `Sessions` 是窗口内关联入会 ID 后的会话数。`Peers` 保留原始参与者 SID 数，`Clients` 是有客户端上报的 SID 数，`ClientJoins` 是该房间上报过的不同 `joinId` 数。没有绑定入会 ID 的 SID 各计一次。自动重连可能更换 SID，用同一 `joinId` 关联，避免把重连误算成多人。结果只代表窗口内观测到的数据，缺样时按 SID 保守计数。

`GET /api/report?room=RM_x&peer=PA_y&from=...&to=...&origin=client`。时间为 Unix 毫秒，左闭右开。省略 room 获取房间列表。省略 origin 优先选择 SFU，缺失时使用客户端样本。除可信 IP 模式外，如已配置 OBSERVER_ADMIN_KEY，查询需携带对应的 Bearer 令牌。

- 顶部总量为所选窗口整个房间的统计，筛选参与者影响图表、明细与时间线。点击轨道查看发布者和各订阅者的实际流量。时间线可查 joinId 和 SID。SFU 和客户端视图可单独切换，数值不相加。发送字节与网卡、TURN、账单存在口径差异。统计点按上报时间分桶，边缘桶可能不完整。
- 重连计数以客户端同一次 attempt 合并信令恢复和连接恢复，无客户端尝试事件时使用服务端 resumed 数。规则只提供调查线索，不代表根因证明。重连耗时从 SDK 开始恢复算起。RTT 和抖动展示窗口峰值。Simulcast 层只在 SFU 返回对应字段时可见。
- ClickHouse TTL 14 天，以 room、at、id 为去重键，查询使用 FINAL。确保重试复用原始 ID 和时间戳。单个聚合查询上限 10 万行，界面时间线保留最新 5000 条。Partial 标记表示需缩小范围。嵌入式文件模式最多保留最近 12 万条可查询记录。

## 本地构建与验证

Go 1.26、Node 22，LiveKit 服务端源码位于相邻的 ../others/livekit-server。本地控制台从 dist 读取静态资源。

```sh
npm ci
npm run build
npm run sdk
go build -o bin/observer ./cmd/observer
go build -o bin/log-forward ./cmd/log-forward
npm pack ./sdk --pack-destination bin
go run ./cmd/sfu-build -src ../others/livekit-server -out bin/livekit-observed
go test ./...
go vet ./...
npm test
bin/observer -demo
```

访问 http://127.0.0.1:8790/ 。去掉 -demo 并设置独立随机 OBSERVER_INGEST_KEY（至少 24 个字符）启动本机文件模式。Windows 构建产物加 .exe 后缀。在当前工作区执行 tests/livekit.ps1 测试 CLI 与 Webhook，增加 -Browser 测试合成视频发布、订阅和 JS 上报。tests/browser.cjs 使用已有相邻 JS SDK 的 Playwright 和系统 Chrome，环境变量 OBSERVER_URL 可指向部署后的控制台。tests/cpp.cmd 使用本机 VS2022 和已有 C++ SDK 依赖。

另一种部署方式为 docker compose up -d --build。需配置互不相同的 OBSERVER_INGEST_KEY、OBSERVER_ADMIN_KEY、CLICKHOUSE_PASSWORD 和 GF_SECURITY_ADMIN_PASSWORD。Compose 默认仅映射回环 8790 和 13000，独立于本次 Linux 用户服务。当前机器没有 Docker，Compose 配置未经运行验证。

用户服务安装脚本 deploy/install-user.sh 接收服务端 IP、访问端 IP 和依赖目录。依赖目录包含 clickhouse 单文件、prom/usr/bin/prometheus 以及 grafana.deb。安装时在用户目录准备 bin/observer、dist、deploy。密钥自动生成，修改配置前备份 state，保留数据和密钥。
