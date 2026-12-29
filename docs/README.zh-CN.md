# LiveKit Media Observer

[本机告警、采集状态与双路会议](operations.zh-CN.md)

用于自建 LiveKit 的会议观测平台。把客户端和 SFU 事件放在同一条时间线上排查重连，按参与者、轨道和订阅关系定位带宽消耗。

## 快速启动

准备 Go 1.26 和 Node.js 22，在仓库根目录运行以下命令。

```sh
npm ci
npm run build
go run ./cmd/observer -demo
```

打开[本地控制台](http://127.0.0.1:8790/)查看模拟的 300 人会议。

[部署与接入指南](guide.zh-CN.md) · [测试端接入](qa.zh-CN.md) · [现场采集与网络重测](replay.zh-CN.md) · [多房间验收](capacity.zh-CN.md) · [选型与排查手册](RESEARCH.zh-CN.md) · [English](../README.md)
