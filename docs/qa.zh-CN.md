# 使用 Web 和 React Native 接入 QA 网络

[接入指南](guide.zh-CN.md) · [故障重测](replay.zh-CN.md) · [English](qa.md)

`@lk-media-observer/client/qa` 是独立测试平台的可选适配器。QA 服务负责一次性邀请、签发 LiveKit 令牌、核对 SID、补传授权与定时弱网控制。业务应用继续使用自己的可信后端和 `observeRoom`。

## 准备

1. 从本项目运行 `npm run sdk`，创建 `bin` 目录并执行 `npm pack ./sdk --pack-destination bin`。在应用中安装 `bin/lk-media-observer-client-1.4.0.tgz`，使用兼容的 `livekit-client`。
2. 管理员在[测试管理](https://192.168.3.147:9443/admin)签发与目标房间、身份、模式和截止时间绑定的一次性邀请。个人设备只需要本人的邀请。需要单向接收时请选择订阅端，双向通话的路径校验需要本人也发布媒体。
3. 测试设备应信任已核验的 QA 服务证书。Web 应用与 QA 门户同源，原生应用使用 HTTPS、WSS 和受限会话票据。用 WireGuard 模式时在 App 中登录后、入会前调用 `await qa.deviceProfile()`，把返回的配置安全交给设备的 WireGuard 客户端并启用。每次请求会轮换这台设备的配置，请勿打印私钥。普通 Web 测试页也能在登录后生成专网配置。每个邀请只能兑换一次。实验室有默认合成视频测试页，无需改造产品也能测试。
4. 实例只服务一个已登录身份和一间活动会议。`session` 是敏感凭据，如需跨进程恢复应置于应用安全存储，不得放入日志、网址、离线上报队列或构建产物。

每批邀请都有 `runId`，可选填构建标签 `build`。在 `signIn` 的返回值中读取 `seat.runId` 和 `seat.build`。签发票据后，服务端先记录尝试。即使没有拿到 SID，适配器也会尝试随离会请求报告 `setup` 或 `connect` 阶段，不发送原始错误文本。管理台可以下载「批次清单」关联每次尝试和后续的 SID。真实网络中断可能导致离会结果缺失，请保留应用侧日志。

## 入会

```ts
import { Room } from "livekit-client"
import { createQAClient } from "@lk-media-observer/client/qa"

const qa = createQAClient({ endpoint: "https://192.168.3.147:9443" })
const { seat, session } = await qa.signIn(invitationCode, displayName)
const queue = await qa.replay()
const room = new Room()
const call = await qa.connect(room, {
  platform: "qa-web",
  intervalMs: 2000,
  recorder: { intervalMs: 500, beforeMs: 60000, afterMs: 30000 },
})
```

`invitationCode` 和 `displayName` 由应用提供。使用新的 `Room` 实例，在连接前按应用现有方式监听轨道。发布音视频仍由应用自己控制。获得权限后，非订阅角色可按需调用 `room.localParticipant.setCameraEnabled(true)`。每次主动入会返回新 `call.joinId`，SDK 自动重连时沿用它。不要在同一房间再创建第二个采集器。

## React Native

初始化 LiveKit 和 WebRTC 全局对象后，给适配器传入持久队列。同一账号再次启动时可调用 `resume`，第一次登录调用 `signIn`。以下是已登录账号的恢复示例。

```ts
import AsyncStorage from "@react-native-async-storage/async-storage"
import { asyncStorageQueue } from "@lk-media-observer/client"
import { createQAClient } from "@lk-media-observer/client/qa"

const qa = createQAClient({
  endpoint: "https://192.168.3.147:9443",
  store: asyncStorageQueue(AsyncStorage),
})
await qa.resume(restoredSession)
const backlog = await qa.replay()
```

将 `platform` 设为 `rn`。网络状态变化传入 `call.observer.context("network", type)`，只使用 `wifi`、`cellular`、`offline` 等类型。网络恢复时调用 `call.observer.flush()`。切后台前尽早调用 `call.observer.persist()`，同时记录 `context("appState", state)`。原生端无需导入浏览器专属诊断插件。已验证 AsyncStorage 接口模拟和真实浏览器适配器，仍需要具体 App 在 iOS、Android 上进行硬件与后台测试。

## 故障、退出和补传

以下调用应绑定到相应的用户操作或测试阶段。`apply` 在服务端接受条件后立即返回。恢复前应留出观察时间。

```ts
const status = await call.status()
if (status?.verified) await call.apply("delay", 10)
await call.mark()
await call.apply("clean")
await call.observer.flush()
const delivery = call.observer.status()
await call.leave()
const finalDelivery = await qa.replay()
if (!finalDelivery.pending) await qa.signOut()
```

- 支持 `delay`、`loss`、`limited`、`reorder`、`media`、`signal`、`offline`、`switch` 和 `clean`。个人预设为 1–60 秒。`direct` 用作无故障对照，`relay` 和 `group` 强制使用分配的中继。只有控制路径已验证才能注入故障，清除条件不要求媒体在线。
- `mark()` 先将采集窗口写入本地，再请求服务端标记。真实断网时标记请求也可能失败，此时仍应在恢复后补传已持久化的采样。`leave()` 可重复调用。退出登录前确认原账号的待发队列清空。
- Web 默认使用 IndexedDB，RN 使用应用传入的 AsyncStorage。队列按服务地址和席位分隔，默认容量 8,192 条，最多 50,000 条。旧会话补传仍要用原来的 SID、入会 ID、时间和事件 ID。保留窗口最多 7 天，授权也必须有效。收到 204 后才确认。空间不足、存储错误、权限过期、设备清理数据或未落盘就被杀进程都可能导致缺样。详见[补传机制](guide.zh-CN.md#弱网和离线补传)。
