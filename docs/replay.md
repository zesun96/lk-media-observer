# Capture and replay network incidents

[Setup](guide.md) · [简体中文](replay.zh-CN.md)

The collector exports a selected participant's measurements as `lk-trace-v1`. The companion `lk-network-lab` application fits an editable network scenario to the capture and starts a fresh, isolated LiveKit room when you request a test.

The [QA service](qa.md) can apply the same capture to a verified live tester, hold it for a bounded time and repeat the compiled condition on another authorized session. For batch traffic and Linux topology runs, use the operator console of the companion project.

## Align two or three participants

Select a main participant and up to two others from the same room. Export or open in Lab to use `lk-traces-v1`. Single captures keep the original format. For `GET /api/replay`, supply one `room`, a common `from` and `to` in milliseconds, and one `peer` parameter per participant in selection order. Aligned captures allow up to 300 seconds and 12,000 rows in total. Duplicate participants, overlapping join aliases and truncated exports are rejected.

The file omits room and participant IDs. Lab creates duplex peers `u1` through `u3` and uses the first peer for reference statistics. Timestamps may reflect clock skew. Choose shared capacity based on known topology. Review the fit before saving a threshold in **Regression cases**. See `lk-network-lab/docs/cases.md` in the companion project.

### Optional clock measurements

Starting in client 1.7.0, set `reportClockSync: true` before joining. Successful media ingestion replies provide the collector's receive and send times. At most once every five seconds, the client records a `clockSync` point with the estimated collector time minus client time and half the residual round trip. This works without high-rate recording. The calculation excludes processing between validation and storage confirmation. Older collectors may provide only the send time, which increases uncertainty. A separate attempt endpoint does not supply clock measurements.

Trace exports retain original relative timestamps and include only the two numeric measurements in `detail.clockMs` and `detail.uncertaintyMs`. A missing clock offset with positive uncertainty represents zero. Leave space at the edges of the export for possible shifts. In Lab, select **Align client clocks to the collector** and **Refit** to apply a bounded correction to a copy. Check the uncertainties before interpreting the order of nearby events. The SFUs still need synchronized clocks.

## Optional client recorder

Install the [client package](guide.md#connect-clients) at version 1.7.0. Add `recorder` to selected sessions. The following snippet uses the same delivery configuration and join ID as the integration guide.

```ts
const watcher = observeRoom(room, {
  ...delivery,
  joinId: opaqueJoinId,
  reportClockSync: true,
  recorder: {intervalMs: 500, beforeMs: 60000, afterMs: 30000, maxTracks: 2},
})

// Call from a support action while the session is still alive.
watcher.capture()
await watcher.persist()
await watcher.flush()
```

The recorder polls up to two tracks by default, favoring active video. The default interval is 1,000 ms, bounded to 250–2,000 ms. The memory ring holds up to 1,024 deltas, with a default 60-second lookback and a 30-second tail. The maximum settings are four tracks, 120 seconds before and 60 seconds after a trigger. Busy simulcast streams can fill the ring earlier. Polling is additional work on the device. Enable it for selected users and measure the overhead.

Triggers include reconnect attempts, poor or lost connection quality, offline events, detected network-type transitions, failed ICE states, ObserveRTC issues, unexpected disconnects, RTT of at least 350 ms, 500 ms of added freeze time, or an interval with at least two lost packets and losses of at least 5% of the packet delta. A trigger drains the ring once. Overlapping triggers extend the tail.

The ring is volatile until triggered. Configure the [offline queue](guide.md) for durable delivery afterward. A killed process can lose untriggered data. Timed-out requests and lost acknowledgements reuse observation IDs for deduplication. High-frequency `networkTrace` rows are excluded from normal traffic totals. The recording uses numeric counters, connection estimates and optional clock offset hints from the HTTP acknowledgment. It never stores the raw WebRTC stats report.

For React Native, register the WebRTC globals and use the app's authenticated endpoint and AsyncStorage adapter. Pass `watcher.context("network", type)` when connectivity changes using `wifi`, `cellular` or `none`. Browser network types are collected only when the browser exposes them. Call `watcher.persist()` before backgrounding. Test device lifecycle behavior on real hardware.

## Export

Select a participant in a room. Choose an incident and a window of 15–300 seconds. The default window includes 60 seconds before and 30 seconds after the incident and is clipped to the current report range. After delayed uploads, query the original incident time. Use **导出网络现场** to save JSON. **在实验室重测** transfers it via same-origin session storage and opens an editable preview.

`GET /api/replay?room=RM_x&peer=PA_x&from=1700000000000&to=1700000090000` uses the normal report authorization policy. Both timestamps are Unix milliseconds. The end is exclusive. The collector follows client SID changes that share the selected join in the same window. It exports relative times, selected event names and numeric counters. Room, participant, track, join and node identifiers and arbitrary log text are omitted. A partial export or more than 12,000 records requires a smaller window.

## Lab connection

For the existing trusted console deployment, set `OBSERVER_LAB=http://127.0.0.1:18791` in the collector environment and configure the lab with `-public-host` equal to the collector's exact IP and port. The application checks the configured client IP and Host before forwarding `/lab/` and removes cookies and authorization headers. The companion user installer configures the drop-in automatically. Keep the lab bound to loopback.

The lab approximates measured loss, delay and jitter with synthetic browser video. It treats missing telemetry as unknown. An observed reconnect alone cannot identify an outage. Inspect the derived timeline, explicitly enable any hypotheses, then compare repeated trials. Do not share sensitive exports or use a customer's production room as a test target.
