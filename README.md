# LiveKit Media Observer

Diagnose reconnects and track bandwidth in self-hosted LiveKit rooms. Correlate client and SFU events, then drill down by participant, track, or subscription.

![English Observer dashboard showing a traffic spike, reconnect diagnostics and track rankings for 300 participants](docs/images/meeting-overview.png)

In the demo meeting, follow the traffic spike to the tracks with the most downstream traffic.

## Quick start

Requires Go 1.26 and Node.js 22.

```sh
npm ci
npm run build
go run ./cmd/observer -demo
```

Open [the local console](http://127.0.0.1:8790/) to explore a simulated 300-person meeting.

[Setup and integration](docs/guide.md) · [QA client](docs/qa.md) · [Network replay](docs/replay.md) · [Simplified Chinese](docs/README.zh-CN.md)
